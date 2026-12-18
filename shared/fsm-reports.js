/**
 * FSM (fsm.html) Reports menu and Query Manager, modelled on the FSM User's Guide v13.0, Chapter 21
 * (Understanding and Using FSM Reports), Chapter 22 / Section 3.4 (Query Manager) and Appendix A/B.
 *
 * Reports (Control Panel > Reports, app.openComponent("report", apt, mode, {report: id})):
 *   Counts         countDemand countCenter countCategory countClass countAfix countDfix countUser countUnassigned
 *   Compliance     compCtd compEte compCta compSpurious compCtf
 *   Histograms     histProgram histAbsolute
 *   Flight lists   surfaceDelay priority tod toc slotHold subOpp dropOut
 *   Slot lists     slotCarrier slotCenter
 *   Coversheet     carrierStats
 * Query Manager (Utilities > Query Manager, app.openComponent("query", apt, mode)).
 *
 * The computations (count tables, compliance checks, histogram bins, slot lists, carrier statistics,
 * query filters) are exported as plain functions and tested by scripts/test-fsm-reports.mjs. Nothing
 * here touches the page until register(app) runs: the UI kit is reached through app.UI.
 *
 * VATSIM notes: there is no OAG schedule, no CDM messages and no slot hold, so SGTD/SGTA, LRTD/LRTA,
 * LGTD/LGTA, ERTD/ERTA and ENTRY show "-", and the Slot Hold report is always empty. Actual runway
 * times come from the feed: ARTD is when a flight was first seen airborne (D.wheelsUp), ARTA when it
 * was seen landed. Control times of flights that landed or dropped out are remembered by this module
 * while a data set is open (the ADL record itself forgets them).
 */
import { ddhhmm, hhmm, ddSlashHhmm, parseDdhhmm, engineClass, buildSlots, US_CENTERS, CAN_CENTERS } from "./fsm-core.js";

const MIN = 60e3;
const HOUR = 3600e3;
/** FSM default taxi time: Absolute Delay = max(0, ETA - (IGTA - taxi)). */
export const TAXI_MIN = 10;

const p2 = (n) => String(n).padStart(2, "0");
const bare = (apt) => String(apt || "").replace(/^K(?=[A-Z0-9]{3}$)/, "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ok = (ms) => ms != null && isFinite(ms);

/* ================================================================ time formats */

/** "dd/hhmm" or "-" (report time columns). */
export const dt = (ms) => (ok(ms) ? ddSlashHhmm(ms) : "-");
/** Prefixed time "L25/2040" (ETD/ETA columns, Appendix B prefixes) or "-". */
export const preTime = (pre, ms) => (ok(ms) ? (pre || "") + ddSlashHhmm(ms) : "-");
/** Six-digit "ddhhmm" (slot lists) or "-". */
export const d6 = (ms) => (ok(ms) ? ddhhmm(ms) : "-");
/** Whole minutes a - b, or null. */
export const diffMin = (a, b) => (ok(a) && ok(b) ? Math.round((a - b) / MIN) : null);

/* ================================================================ counts */

/** The 15-minute (or 30-minute) bin labels of a count list hour block: "00 - 14" … "45 - 59". */
export function binLabels(binMin = 15) {
  if (binMin >= 60) return [];
  const out = [];
  for (let m = 0; m < 60; m += binMin) out.push(`${p2(m)} - ${p2(m + binMin - 1)}`);
  return out;
}

/**
 * Hours a count list covers, like the Time Line: from the hour before the current one to the last
 * hour with data, at least `minHours`, at most `maxHours`. Returns {start (hour ms), hours}.
 */
export function countRange(times, now, minHours = 4, maxHours = 24) {
  const start = Math.floor(now / HOUR) * HOUR - HOUR;
  let last = start + minHours * HOUR;
  for (const t of times) if (ok(t) && t >= start) last = Math.max(last, Math.floor(t / HOUR) * HOUR + HOUR);
  return { start, hours: Math.max(1, Math.min(maxHours, Math.round((last - start) / HOUR))) };
}

/**
 * A count list (Figures 21-1 … 21-10): one block per hour, each with the bin counts, the hour Total
 * and the hour NRP count, per column. o: {start (hour-aligned ms), hours, columns: [key], keyOf(item),
 * timeOf(item), nrpOf(item), binMin (15 | 30 | 60), other: column key for keys not in the list}.
 * Returns {columns, withTotal, binMin, labels, blocks: [{hour, bins: [[n per column]], binTotals,
 * total: [n per column], totalAll, nrp, nrpAll}], grand: [n per column], grandAll}.
 */
export function countTable(items, o) {
  const { start, hours, columns, keyOf, timeOf, nrpOf = () => false, binMin = 15, other = null } = o;
  const nb = binMin >= 60 ? 1 : Math.round(60 / binMin);
  const ci = new Map(columns.map((c, i) => [c, i]));
  const zeros = () => columns.map(() => 0);
  const blocks = Array.from({ length: hours }, (_, h) => ({ hour: start + h * HOUR, bins: Array.from({ length: nb }, zeros), total: zeros(), nrp: zeros() }));
  for (const it of items) {
    const t = timeOf(it);
    if (!ok(t)) continue;
    const h = Math.floor((t - start) / HOUR);
    if (h < 0 || h >= hours) continue;
    let i = ci.get(keyOf(it));
    if (i == null && other != null) i = ci.get(other);
    if (i == null) continue;
    const b = Math.min(nb - 1, Math.floor((t - start - h * HOUR) / (Math.min(binMin, 60) * MIN)));
    const bl = blocks[h];
    bl.bins[b][i]++;
    bl.total[i]++;
    if (nrpOf(it)) bl.nrp[i]++;
  }
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  const grand = zeros();
  for (const bl of blocks) {
    bl.binTotals = bl.bins.map(sum);
    bl.totalAll = sum(bl.total);
    bl.nrpAll = sum(bl.nrp);
    bl.total.forEach((n, i) => { grand[i] += n; });
  }
  return { columns, withTotal: columns.length > 1, binMin, labels: binLabels(binMin), blocks, grand, grandAll: sum(grand) };
}

/** A count list as fixed-width text (File > Save As). */
export function countText(tb, { title = "", header = "", nrp = true } = {}) {
  const cols = [...tb.columns, ...(tb.withTotal ? ["TOTAL"] : [])];
  const w = cols.map((c) => Math.max(5, c.length) + 2);
  const out = [];
  if (title) out.push(title);
  if (header) out.push(header);
  out.push("");
  out.push("DATE     TIME     " + cols.map((c, i) => c.padStart(w[i])).join(""));
  const line = (date, label, vals) => out.push(date.padEnd(9) + label.padStart(7) + "  " + vals.map((v, i) => String(v).padStart(w[i])).join(""));
  for (const bl of tb.blocks) {
    const date = ddSlashHhmm(bl.hour);
    let first = true;
    tb.labels.forEach((lab, b) => { line(first ? date : "", lab, [...bl.bins[b], ...(tb.withTotal ? [bl.binTotals[b]] : [])]); first = false; });
    line(first ? date : "", "Total", [...bl.total, ...(tb.withTotal ? [bl.totalAll] : [])]);
    if (nrp) line("", "NRP", [...bl.nrp, ...(tb.withTotal ? [bl.nrpAll] : [])]);
    out.push("-".repeat(18 + w.reduce((s, x) => s + x, 0)));
  }
  return out.join("\n");
}

/** Count By Center columns (Figure 21-4): the Canadian then the US centers, then ZZZ. */
export const COUNT_CENTERS = [...CAN_CENTERS, ...US_CENTERS];
const FIR3 = { CZEG: "CZE", CZQM: "CZM", CZQX: "CZQ", CZUL: "CZU", CZVR: "CZV", CZWG: "CZW", CZYZ: "CZY" };
/** A departure center as a Count By Center column: CZYZ → CZY, unknown / foreign → ZZZ. */
export function centerKey(c) {
  const s = String(c || "").toUpperCase();
  const k = FIR3[s] || s;
  return COUNT_CENTERS.includes(k) ? k : "ZZZ";
}
/** The n most frequent non-empty keys (By Departure Fix: the top 11 fixes; the rest go to Other). */
export function topKeys(items, keyOf, n = 11) {
  const m = new Map();
  for (const it of items) { const k = keyOf(it); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n).map((e) => e[0]);
}

/**
 * Unassigned slots: the slot times left over once each bin's used slots are taken out (a slot is
 * used by a flight whose CTA falls in the same bin). Returns the unassigned slot times.
 */
export function unassignedSlots(slotTimes, usedTimes, binMin = 15) {
  const bin = (t) => Math.floor(t / (binMin * MIN));
  const used = new Map();
  for (const t of usedTimes) if (ok(t)) used.set(bin(t), (used.get(bin(t)) || 0) + 1);
  const out = [];
  for (const t of [...slotTimes].sort((a, b) => a - b)) {
    const b = bin(t), n = used.get(b) || 0;
    if (n > 0) used.set(b, n - 1); else out.push(t);
  }
  return out;
}

/* ================================================================ compliance and delays */

/** CTD compliance (EC alarm): ARTD more than `tol` minutes before or after the CTD. null when unknown. */
export function ctdCompliance(ctd, artd, tol = 5) {
  const diff = diffMin(artd, ctd);
  return diff == null ? null : { diff, alarm: Math.abs(diff) > tol };
}
/** CTA compliance (CC alarm): ARTA more than `tol` minutes before or after the CTA. */
export function ctaCompliance(cta, arta, tol = 5) {
  const diff = diffMin(arta, cta);
  return diff == null ? null : { diff, alarm: Math.abs(diff) > tol };
}
/**
 * ETE compliance (EA alarm): |(ARTA - ARTD) - (OCTA - OCTD)| > tol (default 15). Uncontrolled flights
 * compare with the original ETE (OETA - OETD). Returns {actual, planned, diff, alarm} or null.
 */
export function eteCompliance(t, tol = 15) {
  const actual = diffMin(t.arta, t.artd);
  const planned = ok(t.octa) && ok(t.octd) ? diffMin(t.octa, t.octd) : diffMin(t.oeta, t.oetd);
  if (actual == null || planned == null) return null;
  const diff = actual - planned;
  return { actual, planned, diff, alarm: Math.abs(diff) > tol };
}
/** Program Delay (Appendix B) = max(0, CTA - BETA), minutes; null without both times. */
export function programDelayMin(r) {
  const d = diffMin(r.cta, r.beta);
  return d == null ? null : Math.max(0, d);
}
/** Absolute Delay = max(0, ETA - (IGTA - taxi)), minutes; null without both times. */
export function absoluteDelayMin(r, taxi = TAXI_MIN) {
  const d = scheduleVariation(r, taxi);
  return d == null ? null : Math.max(0, d);
}
/** Schedule Variation = ETA - (IGTA - taxi) (may be negative). */
export function scheduleVariation(r, taxi = TAXI_MIN) {
  return ok(r.eta) && ok(r.igta) ? Math.round((r.eta - (r.igta - taxi * MIN)) / MIN) : null;
}

/** Histogram bins: Program Delay 0-14 … 150+ (11 bins), Absolute Delay 0-14 … 360+ (25 bins). */
export const HIST = {
  program: { binMin: 15, bins: 11, title: "Program Delay", file: "atc_delay.png", x: "Program Delay (minutes)" },
  absolute: { binMin: 15, bins: 25, title: "Absolute Delay", file: "absolute_delay.png", x: "Absolute Delay (minutes)" },
};
export function histLabels(binMin, bins) {
  return Array.from({ length: bins }, (_, i) => (i === bins - 1 ? `${i * binMin}+` : `${i * binMin}-${i * binMin + binMin - 1}`));
}
/** Bin index of a delay (the last bin is open-ended), or -1 for null / negative. */
export function histBin(v, binMin, bins) {
  if (v == null || !isFinite(v) || v < 0) return -1;
  return Math.min(bins - 1, Math.floor(v / binMin));
}
/** Counts per bin. */
export function histogram(values, binMin, bins) {
  const out = new Array(bins).fill(0);
  for (const v of values) { const i = histBin(v, binMin, bins); if (i >= 0) out[i]++; }
  return out;
}
/** A "nice" axis maximum and tick step for a count. */
export function niceAxis(max) {
  if (!(max > 0)) return { max: 5, step: 1 };
  const raw = max / 5, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const st = Math.max(1, Math.round(step));
  return { max: Math.ceil(max / st) * st, step: st };
}
/**
 * The histogram as SVG (green bars with black outlines on a white plot, black axes, the label under
 * each bar). Each bar carries data-bin.
 */
export function histSvg({ counts, labels, W = 640, H = 360, title = "", xTitle = "", yTitle = "Number of Flights" }) {
  const L = 54, R = 16, T = 34, rot = labels.length > 14;
  const B = rot ? 78 : 54;
  const pw = Math.max(50, W - L - R), ph = Math.max(40, H - T - B);
  const ax = niceAxis(Math.max(0, ...counts));
  const bw = pw / labels.length;
  const y = (v) => T + ph - (v / ax.max) * ph;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Tahoma, Arial, sans-serif" font-weight="bold" font-size="11">`;
  s += `<rect width="${W}" height="${H}" fill="#d4d0c8"/><rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="#fff" stroke="#000"/>`;
  s += `<text x="${W / 2}" y="20" text-anchor="middle" font-size="14">${esc(title)}</text>`;
  for (let v = 0; v <= ax.max; v += ax.step) {
    s += `<line x1="${L - 4}" x2="${L + pw}" y1="${y(v)}" y2="${y(v)}" stroke="${v ? "#d8d8d8" : "#000"}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  counts.forEach((n, i) => {
    const x = L + i * bw;
    if (n > 0) s += `<rect class="hbar" data-bin="${i}" x="${x + bw * 0.12}" y="${y(n)}" width="${bw * 0.76}" height="${T + ph - y(n)}" fill="#00b000" stroke="#000"/>`;
    s += `<rect class="hhit" data-bin="${i}" x="${x}" y="${T}" width="${bw}" height="${ph}" fill="transparent"/>`;
    const lx = x + bw / 2, ly = T + ph + 14;
    s += rot ? `<text x="${lx}" y="${ly}" text-anchor="end" transform="rotate(-60 ${lx} ${ly})">${esc(labels[i])}</text>` : `<text x="${lx}" y="${ly}" text-anchor="middle">${esc(labels[i])}</text>`;
  });
  s += `<line x1="${L}" x2="${L}" y1="${T}" y2="${T + ph}" stroke="#000"/>`;
  s += `<text x="${L + pw / 2}" y="${H - 8}" text-anchor="middle">${esc(xTitle)}</text>`;
  s += `<text x="14" y="${T + ph / 2}" text-anchor="middle" transform="rotate(-90 14 ${T + ph / 2})">${esc(yTitle)}</text>`;
  return s + "</svg>";
}

/* ================================================================ slot lists */

/**
 * ASLOT labels (Glossary): arrival airport + slot time + a letter telling slots at the same minute
 * apart: "FLL.111750A", "FLL.111750B". rows: [{acid, arr, cta}] (changed in place, also returned).
 */
export function assignAslots(rows) {
  const seen = new Map();
  for (const r of [...rows].sort((a, b) => (a.cta ?? Infinity) - (b.cta ?? Infinity) || String(a.acid).localeCompare(String(b.acid)))) {
    if (!ok(r.cta)) { r.aslot = "-"; continue; }
    const k = `${bare(r.arr)}.${ddhhmm(r.cta)}`;
    const n = seen.get(k) || 0;
    seen.set(k, n + 1);
    r.aslot = k + String.fromCharCode(65 + (n % 26));
  }
  return rows;
}
/**
 * Group slot list rows: [{key, rows sorted by CTD}], pseudo carriers (".GA") first, then
 * alphabetical, or in `order` when given (By Center).
 */
export function slotGroups(rows, keyOf, order = null) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  const rank = (k) => (order ? ((order.indexOf(k) + 1) || 999) : k.startsWith(".") ? 0 : 1);
  return [...m.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([key, list]) => ({ key, rows: list.sort((a, b) => (a.ctd ?? Infinity) - (b.ctd ?? Infinity) || String(a.acid).localeCompare(String(b.acid))) }));
}
const SLOT_HDR = "ACID    ASLOT          DEP  ARR  CTD    CTA    TYPE EX CX SH ERTA   IGTD";
/** One slot list line, in the column layout of Figure 21-20. */
export function slotLine(r) {
  const yn = (v) => (v ? "Y" : "-");
  return String(r.acid).padEnd(8) + String(r.aslot || "-").padEnd(15) + bare(r.dep).padEnd(5) + bare(r.arr).padEnd(5) +
    d6(r.ctd).padEnd(7) + d6(r.cta).padEnd(7) + String(r.type || "-").padEnd(5) + yn(r.ex).padEnd(3) + yn(r.cx).padEnd(3) + yn(r.sh).padEnd(3) +
    d6(r.erta).padEnd(7) + d6(r.igtd);
}
/** Slot list text: "B8 LIST REPORT" (By Carrier, label AIRLINE) or "B6 LIST REPORT" (By Center, label DEP CNTR). */
export function slotListText(groups, { title = "B8 LIST REPORT", label = "AIRLINE" } = {}) {
  const out = [`       ${title}`, ""];
  if (!groups.length) out.push("     NO SLOTS");
  for (const g of groups) {
    out.push(`     ${label}  ${g.key}`, SLOT_HDR);
    for (const r of g.rows) out.push(slotLine(r));
    out.push("");
  }
  return out.join("\n");
}
/** Slot list carrier: ".GA" for general aviation and military, else the carrier code. */
export function slotCarrier(r) {
  if (r.user === "G" || r.user === "M" || !r.carrier || r.carrier === "GA") return ".GA";
  return r.carrier;
}

/* ================================================================ carrier statistics */

/** Carrier Statistics carrier row (Figure 21-26): the carrier, or the pseudo carriers GA\M and Other. */
export function carrierGroup(r) {
  if (r.user === "G" || r.user === "M") return "GA\\M";
  if (!r.carrier || r.carrier === "GA" || r.user === "O" || r.user === "U") return "Other";
  return r.carrier;
}
/**
 * Carrier Statistics (Section 21, Coversheet Reports). rows: [{group, cdm, exempt, cnx, scheduled,
 * delay (minutes, by the chosen Delay Type)}]. On Time % is the share of non-exempt flights with less
 * than 15 minutes of delay. Total% is the carrier's share of all delay minutes; Avg is over all its
 * flights, AffAvg over its non-exempt flights; %Delay / %Traffic is the equity ratio (1 = fair).
 * Returns {rows: [stat], total, sched, nonSched}.
 */
export function carrierStatistics(rows, { onTimeMin = 15 } = {}) {
  const live = rows.filter((r) => !r.cnx);
  const allDelay = live.reduce((s, r) => s + (r.exempt ? 0 : r.delay || 0), 0);
  const allTraffic = live.length;
  const stat = (name, list, cdm, equity = true) => {
    const fl = list.filter((r) => !r.cnx);
    const ne = fl.filter((r) => !r.exempt);
    const d = ne.map((r) => r.delay || 0);
    const total = d.reduce((s, x) => s + x, 0);
    const share = allDelay ? (100 * total) / allDelay : 0;
    const traffic = allTraffic ? fl.length / allTraffic : 0;
    return {
      name, cdm, total: list.length, nonExempt: ne.length, exempt: fl.length - ne.length, cnx: list.length - fl.length,
      onTime: ne.length ? (100 * ne.filter((r) => (r.delay || 0) < onTimeMin).length) / ne.length : 0,
      delayTotal: total, delayPct: share, avg: fl.length ? total / fl.length : 0, affAvg: ne.length ? total / ne.length : 0,
      max: d.length ? Math.max(...d) : null, min: d.length ? Math.min(...d) : null,
      equity: equity ? (allDelay && traffic ? share / 100 / traffic : 0) : null,
    };
  };
  const by = new Map();
  for (const r of rows) { if (!by.has(r.group)) by.set(r.group, []); by.get(r.group).push(r); }
  const pseudo = (k) => (k === "Other" ? 1 : k === "GA\\M" ? 2 : 0);
  const keys = [...by.keys()].sort((a, b) => pseudo(a) - pseudo(b) || a.localeCompare(b));
  return {
    rows: keys.map((k) => stat(k, by.get(k), pseudo(k) ? "N" : (by.get(k)[0].cdm || "Y"))),
    total: stat("Total", rows, "NA", false),
    sched: stat("Scheduled", rows.filter((r) => r.scheduled), "NA", false),
    nonSched: stat("Non-Sched", rows.filter((r) => !r.scheduled), "NA", false),
  };
}
/** Carrier Statistics text, laid out like Figure 21-26. */
export function carrierStatsText(st) {
  const f1 = (x) => x.toFixed(1).padStart(4);
  const line = (s) => s.name.padEnd(10) + s.cdm.padEnd(5) +
    `${String(s.total).padStart(3)} / ${String(s.nonExempt).padStart(3)} / ${String(s.exempt).padStart(3)} / ${String(s.cnx).padStart(3)}` +
    `       ${f1(s.onTime)}    ${String(s.delayTotal).padStart(5)} / ${f1(s.delayPct)} / ${f1(s.avg)} / ${f1(s.affAvg)}` +
    `    ${(s.max == null ? "NA" : String(s.max)).padStart(3)} / ${(s.min == null ? "NA" : String(s.min)).padEnd(3)}   ${s.equity == null ? "NA" : s.equity.toFixed(2)}`;
  const rule = "-".repeat(104);
  return [
    "Carrier   CDM  #Flights Affected            On Time          Delay                  Delay       %Delay /",
    "Name      MBR  Total/Non_Exempt/Exempt/CNX     %      Total/Total%/ Avg  /AffAvg    Max / Min   %Traffic",
    "",
    ...st.rows.map(line),
    rule, line(st.total), rule, line(st.sched), line(st.nonSched),
  ].join("\n");
}

/* ================================================================ query filters */

/**
 * Query Manager attributes (Edit Constraint "Attributes" pane). type: text | num | time | bool | enum.
 * get(record) reads an FSM record (fsm-data.js record fields).
 */
export const Q_ATTRS = [
  { id: "ACID", type: "text", get: (r) => r.acid || r.cs },
  { id: "MAJOR", type: "text", get: (r) => r.major },
  { id: "ORIG", type: "text", get: (r) => r.orig },
  { id: "DEST", type: "text", get: (r) => r.dest },
  { id: "DCENTR", type: "text", get: (r) => r.depCenter },
  { id: "ACENTR", type: "text", get: (r) => r.arrCenter },
  { id: "TYPE", type: "text", get: (r) => r.type },
  { id: "AFIX", type: "text", get: (r) => r.afix },
  { id: "DFIX", type: "text", get: (r) => r.dfix },
  { id: "AC_CAT", type: "enum", values: ["J", "T", "P"], get: (r) => r.cat },
  { id: "CLASS", type: "enum", values: ["S", "L", "H", "J", "U"], get: (r) => r.cls },
  { id: "USER", type: "enum", values: ["C", "F", "T", "M", "G", "O", "U"], get: (r) => r.user },
  { id: "CDM", type: "enum", values: ["Y", "N"], get: (r) => r.cdm },
  { id: "STATUS", type: "enum", values: ["ARR", "ACT", "GS", "CTD", "CTDX", "PAST", "NOCTD", "CNX"], get: (r) => r.status },
  { id: "DELAY_STATUS", type: "enum", values: ["GDP", "GSD", "DAS", "TOD"], get: (r) => r.delayStatus },
  { id: "CTL_TYPE", type: "enum", values: ["GDP", "GS", "COMP", "DAS", "UDP", "GAAP", "BLKT", "SUB", "UPD"], get: (r) => r.ctlType },
  { id: "CTL_ELEM", type: "text", get: (r) => r.ctlElement },
  { id: "CNX_STATUS", type: "enum", values: ["TO", "DV"], get: (r) => r.cnx },
  { id: "RULES", type: "enum", values: ["I", "V"], get: (r) => r.rules },
  { id: "ETD_PREFIX", type: "enum", values: ["S", "P", "T", "E", "A"], get: (r) => r.etdPre },
  { id: "ETA_PREFIX", type: "enum", values: ["E", "C", "A"], get: (r) => r.etaPre },
  { id: "ETD", type: "time", get: (r) => r.etd },
  { id: "ETA", type: "time", get: (r) => r.eta },
  { id: "CTD", type: "time", get: (r) => r.ctd },
  { id: "CTA", type: "time", get: (r) => r.cta },
  { id: "IGTD", type: "time", get: (r) => r.igtd },
  { id: "IGTA", type: "time", get: (r) => r.igta },
  { id: "ETE", type: "num", get: (r) => r.ete },
  { id: "GCD", type: "num", get: (r) => r.gcd },
  { id: "ALTITUDE", type: "num", get: (r) => r.alt },
  { id: "ABS_DELAY", type: "num", get: (r) => r.absDelay },
  { id: "PROG_DELAY", type: "num", get: (r) => r.progDelay },
  { id: "REMARKS", type: "text", get: (r) => r.remarks },
  { id: "ROUTE", type: "text", get: (r) => r.route },
  { id: "isFsArrival", type: "bool", get: (r) => r.kind === "arr" },
  { id: "isFsDeparture", type: "bool", get: (r) => r.kind === "dep" },
  { id: "isFsActive", type: "bool", get: (r) => !!r.active },
  { id: "isFsArrived", type: "bool", get: (r) => r.status === "ARR" },
  { id: "isFsCNX", type: "bool", get: (r) => r.status === "CNX" },
  { id: "isFsCnxRM", type: "bool", get: (r) => r.cnx === "RM" },
  { id: "isFsDOnotCNX", type: "bool", get: (r) => !!r.drop && r.status !== "CNX" },
  { id: "isFsGS", type: "bool", get: (r) => !!r.gs },
  { id: "isFsCTD", type: "bool", get: (r) => !!r.ctd },
  { id: "isFsPastETD", type: "bool", get: (r) => r.status === "PAST" },
  { id: "isFsTaxied", type: "bool", get: (r) => r.etdPre === "T" },
  { id: "isFsPriority", type: "bool", get: (r) => !!r.priority },
  { id: "isFsPrefile", type: "bool", get: (r) => !!r.f?.prefile },
];
const ATTR = new Map(Q_ATTRS.map((a) => [a.id, a]));
/** Operators per attribute type (Edit Constraint "Operators" pane). */
export const Q_OPS = {
  text: ["EQUALS", "NOT_EQUALS", "CONTAINS", "STARTS_WITH", "IN", "NOT_IN", "IS_EMPTY"],
  enum: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN", "IS_EMPTY"],
  num: ["EQUALS", "NOT_EQUALS", "LESS_THAN", "GREATER_THAN", "BETWEEN"],
  time: ["BEFORE", "AFTER", "BETWEEN", "WITHIN_NEXT_MIN", "IS_EMPTY"],
  bool: ["EQUALS"],
};
export const qAttr = (id) => ATTR.get(id) || null;
export const opsFor = (id) => Q_OPS[qAttr(id)?.type] || [];
const list = (v) => String(v ?? "").toUpperCase().split(/[\s,;:]+/).filter(Boolean);

/** Does one constraint {attr, op, value} hold for a record? Times are ddhhmm / hhmm (nearest to now). */
export function evalConstraint(c, r, now = Date.now()) {
  const a = qAttr(c.attr);
  if (!a) return false;
  const v = a.get(r);
  const op = c.op || "EQUALS";
  const val = c.value ?? "";
  if (op === "IS_EMPTY") return v == null || v === "";
  if (a.type === "bool") return !!v === (String(val).toUpperCase() !== "FALSE");
  if (a.type === "num") {
    if (v == null || !isFinite(v)) return false;
    const [x, y] = String(val).split(/[\s,;-]+/).filter(Boolean).map(Number);
    if (op === "EQUALS") return v === x;
    if (op === "NOT_EQUALS") return v !== x;
    if (op === "LESS_THAN") return v < x;
    if (op === "GREATER_THAN") return v > x;
    if (op === "BETWEEN") return v >= Math.min(x, y) && v <= Math.max(x, y);
    return false;
  }
  if (a.type === "time") {
    if (!ok(v)) return false;
    if (op === "WITHIN_NEXT_MIN") return v >= now && v <= now + (+val || 0) * MIN;
    const [x, y] = String(val).split(/[\s,;-]+/).filter(Boolean).map((s) => parseDdhhmm(s, now));
    if (op === "BEFORE") return x != null && v < x;
    if (op === "AFTER") return x != null && v > x;
    if (op === "BETWEEN") return x != null && y != null && v >= Math.min(x, y) && v <= Math.max(x, y) + MIN - 1;
    return false;
  }
  const s = String(v ?? "").toUpperCase();
  const q = String(val).toUpperCase().trim();
  if (op === "EQUALS") return s === q;
  if (op === "NOT_EQUALS") return s !== q;
  if (op === "CONTAINS") return !!q && s.includes(q);
  if (op === "STARTS_WITH") return !!q && s.startsWith(q);
  if (op === "IN") return list(q).includes(s);
  if (op === "NOT_IN") return !list(q).includes(s);
  return false;
}
/** Evaluate a filter tree: AND (all children), OR (any child), CONSTRAINT. An empty AND matches all. */
export function evalFilter(node, r, now = Date.now()) {
  if (!node) return true;
  if (node.type === "CONSTRAINT") return evalConstraint(node, r, now);
  const kids = node.children || [];
  if (node.type === "OR") return kids.some((k) => evalFilter(k, r, now));
  return kids.every((k) => evalFilter(k, r, now));
}
/** "[isFsCNX EQUALS TRUE]" (the Query Manager tree shows constraints this way). */
export const constraintText = (c) => `[${c.attr} ${c.op}${c.op === "IS_EMPTY" ? "" : " " + String(c.value ?? "").toUpperCase()}]`;
const K = (attr, op, value) => ({ type: "CONSTRAINT", name: attr, attr, op, value });
/** Built In Filters (Figure 3-26, read-only). */
export const BUILT_IN = [
  { type: "AND", name: "Priority", children: [K("isFsPriority", "EQUALS", "TRUE")] },
  { type: "CONSTRAINT", name: "Removed", attr: "isFsCnxRM", op: "EQUALS", value: "TRUE" },
  { type: "CONSTRAINT", name: "Cancelled", attr: "isFsCNX", op: "EQUALS", value: "TRUE" },
  { type: "CONSTRAINT", name: "DO_not_CNX", attr: "isFsDOnotCNX", op: "EQUALS", value: "TRUE" },
  { type: "OR", name: "Arrived", children: [K("isFsArrived", "EQUALS", "TRUE"), K("ETA_PREFIX", "EQUALS", "A")] },
  { type: "AND", name: "Active", children: [K("isFsActive", "EQUALS", "TRUE"), K("isFsCNX", "EQUALS", "FALSE")] },
  { type: "AND", name: "Ground_Stopped", children: [K("isFsGS", "EQUALS", "TRUE"), K("isFsActive", "EQUALS", "FALSE")] },
  { type: "AND", name: "Departing-PastETD", children: [K("STATUS", "EQUALS", "PAST")] },
  { type: "AND", name: "Departing-CTD", children: [K("STATUS", "EQUALS", "CTD")] },
  { type: "AND", name: "Departing-NoCTD", children: [K("STATUS", "EQUALS", "NOCTD")] },
  { type: "AND", name: "Departing-Other", children: [K("STATUS", "EQUALS", "CTDX")] },
  { type: "AND", name: "Airline", children: [K("USER", "EQUALS", "C"), K("isFsCNX", "EQUALS", "FALSE")] },
  { type: "AND", name: "General_Aviation", children: [K("USER", "EQUALS", "G")] },
  { type: "AND", name: "Military", children: [K("USER", "EQUALS", "M")] },
  { type: "AND", name: "Heavy_Super", children: [K("CLASS", "IN", "H J")] },
  { type: "AND", name: "Time_Out_Delayed", children: [K("DELAY_STATUS", "EQUALS", "TOD")] },
  { type: "AND", name: "Delayed_15_Plus", children: [K("ABS_DELAY", "GREATER_THAN", "14"), K("isFsCNX", "EQUALS", "FALSE")] },
  { type: "AND", name: "Prefiled", children: [K("isFsPrefile", "EQUALS", "TRUE")] },
];
/** A unique filter name: "Arrivals", then "Arrivals(1)" when taken (Section 22, Create Filter). */
export function uniqueName(name, taken) {
  const set = new Set(taken);
  if (!set.has(name)) return name;
  for (let i = 1; ; i++) if (!set.has(`${name}(${i})`)) return `${name}(${i})`;
}

/* ================================================================ records (need the app) */

const MEM = new Map();      // cs → remembered control and base times (kept for landed and cancelled flights)
const isLanded = (r) => r.status === "ARR";
const isCnx = (r) => r.status === "CNX";

/** Remember each open flight's control and base times so ARR / CNX rows keep them. */
function remember(app, rows) {
  const now = app.adl();
  for (const r of rows) {
    if (isLanded(r) || isCnx(r)) continue;
    const m = MEM.get(r.cs) || { prefileOnly: true };
    if (r.ctd && m.octd == null) { m.octd = r.ctd; m.octa = r.cta; }
    if (r.ctd) { m.ctd = r.ctd; m.ctlType = r.ctlType; m.ctlElement = r.ctlElement; }
    if (r.cta) { m.cta = r.cta; if (!r.active) m.ctaDep = r.cta; }
    for (const k of ["oetd", "oeta", "betd", "beta", "igtd", "igta", "absDelay", "progDelay", "ete", "depCenter", "arrCenter", "afix", "dfix"]) if (r[k] != null) m[k] = r[k];
    m.prefileOnly = m.prefileOnly && !!r.f?.prefile;
    m.lastEta = r.eta;
    m.seen = now;
    MEM.set(r.cs, m);
  }
  if (MEM.size > 5000) for (const [cs, m] of MEM) if (now - m.seen > 14 * HOUR) MEM.delete(cs);
}

/** Copy of a record with the report fields: ARTD, ARTA, PGTD, OCTD/OCTA, LTOD; remembered times for ARR / CNX. */
function enrich(app, r, now) {
  const m = MEM.get(r.cs) || {};
  const o = { ...r };
  if (isLanded(r) || isCnx(r)) {
    for (const k of ["ctd", "cta", "ctlType", "ctlElement", "oetd", "oeta", "betd", "beta", "igtd", "igta", "ete", "afix", "dfix"]) if (o[k] == null && m[k] != null) o[k] = m[k];
    if (!o.absDelay && m.absDelay) o.absDelay = m.absDelay;
    if (!o.progDelay && m.progDelay) o.progDelay = m.progDelay;
    if (!o.arrCenter && m.arrCenter) o.arrCenter = m.arrCenter;
    if (o.ctd == null) { try { const e = app.Dm.edctFor(r.cs); if (e) { o.ctd = e.t; o.ctlElement = o.ctlElement || e.apt; } } catch (_) {} }
  }
  o.octd = m.octd ?? (r.ctd || null);
  o.octa = m.octa ?? (r.cta || null);
  o.ctaDep = m.ctaDep ?? (r.active ? null : r.cta);
  o.prefileOnly = m.prefileOnly ?? !!r.f?.prefile;
  o.artd = app.D.wheelsUp?.get(r.cs) ?? null;
  o.arta = isLanded(r) ? r.eta : null;
  if (isLanded(r) && m.lastEta) o.etaWas = m.lastEta;
  try { o.pgtd = r.f && r.f.deptime ? app.CC.proposedWheelsUp(r.f, now) : null; } catch (_) { o.pgtd = null; }
  o.ltod = r.delayStatus === "TOD" && ok(r.oetd) ? Math.max(0, Math.round((now - r.oetd) / MIN)) : null;
  if (!o.arrCenter) { try { o.arrCenter = app.Dm.artccOf(app.CC.normApt(r.dest)) || null; } catch (_) {} }
  return o;
}

/** A record overlaid with its GDT model row (GDT mode): modeled CTA / EDCT / delay. */
export function withModel(r, m, taxi = TAXI_MIN) {
  if (!m) return r;
  const ctl = !m.exempt;
  const o = { ...r, gdt: m, exempt: !!m.exempt, reason: m.reason || "", control: m.control };
  if (ctl) { o.ctd = m.edct ?? r.ctd; o.ctlType = m.control === "EXEMPT" ? r.ctlType : m.control; o.etaPre = "C"; }
  if (m.cta != null) { o.cta = ctl ? m.cta : r.cta; o.eta = m.cta; }
  o.ctaDep = null;
  o.progDelay = ctl ? m.delayMin || 0 : 0;
  o.absDelay = absoluteDelayMin(o, taxi) ?? r.absDelay;
  return o;
}

/** All records of a data set for the reports (GDT: arrivals carry the modeled times when a model exists). */
export function reportRows(app, apt, mode) {
  const base = app.rows(apt);
  if (mode !== "GDT") remember(app, base);
  const now = app.adl();
  let rows = base.map((r) => enrich(app, r, now));
  if (mode === "GDT") {
    const v = app.gdtView(apt);
    if (v) rows = rows.map((r) => (r.kind === "arr" ? withModel(r, v.byCs.get(r.cs)) : r));
  }
  return rows;
}

/** An FSM record for any flight in the feed (Query Manager over the whole network). */
let feedCache = { key: "", rows: [] };
function feedRows(app) {
  const D = app.D;
  const key = `${D.feedAt}|${D.flights.length}|${Object.keys(D.hub?.edcts || {}).length}`;
  if (feedCache.key === key) return feedCache.rows;
  const now = app.adl();
  const rows = [];
  for (const f of D.flights) { try { rows.push(feedRecord(app, f, now)); } catch (e) { /* skip a malformed flight */ } }
  feedCache = { key, rows };
  return rows;
}
function feedRecord(app, f, now) {
  const { CC, Dm, D } = app;
  const e = Dm.edctFor(f.cs);
  const h = D.hist.get(f.cs) || {};
  const orig = CC.normApt(f.dep), dest = CC.normApt(f.arr);
  const etd = f.air ? D.wheelsUp.get(f.cs) ?? null : (() => { try { return CC.departureTime(f, now, TAXI_MIN); } catch (_) { return null; } })();
  const eta = f.arrived ? null : D.etas.get(f.cs) ?? null;
  const carrier = CC.carrierOf(f.cs);
  const safe = (fn) => { try { return fn(); } catch (_) { return null; } };
  const r = {
    cs: f.cs, acid: f.cs, f, apt: dest, kind: "arr", major: carrier, carrier, orig: f.dep, dest: f.arr, type: f.type || "",
    cat: engineClass(f.type), cls: Dm.weightClass(f.type), user: Dm.userClass(f), cdm: carrier !== "GA" ? "Y" : "N",
    afix: safe(() => CC.arrivalFixOf(f.route, dest)), dfix: safe(() => CC.departureFixOf(f.route, orig)),
    depCenter: Dm.artccOf(orig) || "ZZZ", arrCenter: Dm.artccOf(dest), active: !!f.air,
    etd, etdPre: f.air ? "A" : f.prefile ? "P" : (f.gs || 0) >= 5 ? "T" : "P",
    eta, etaPre: f.arrived ? "A" : e ? "C" : "E", ete: ok(eta) && ok(etd) ? Math.round((eta - etd) / MIN) : null,
    ctd: e?.t ?? null, cta: null, ctlElement: e?.apt || null, ctlType: e ? "GDP" : null, gs: false,
    igtd: h.igtd ?? null, igta: h.igta ?? null, oetd: h.oetd ?? null, oeta: h.oeta ?? null, betd: h.betd ?? null, beta: h.beta ?? null,
    priority: /LIFEGUARD|MEDEVAC|\bLFG\b|STS\/(MEDEVAC|HOSP)/i.test(f.remarks || ""), route: f.route, alt: f.fpAlt, rules: f.rules, remarks: f.remarks || "",
    status: f.arrived ? "ARR" : f.air ? "ACT" : e ? "CTD" : "NOCTD", delayStatus: e ? "GDP" : "",
  };
  r.absDelay = absoluteDelayMin(r) ?? 0;
  r.progDelay = 0;
  return r;
}

/* ================================================================ register */

let APP = null;
const CSS = `
.rc-hdr { text-align: left; padding: 4px 0 3px 48px; white-space: nowrap; }
table.rcount { border-collapse: collapse; background: #fff; font: bold 11px Tahoma, Arial; }
table.rcount th { position: sticky; top: 0; z-index: 1; background: linear-gradient(#f4f4f4, #d6d6d6); border: 1px solid #9a9a9a; padding: 1px 6px; font-size: 10px; min-width: 34px; }
table.rcount td { border-left: 1px solid #c8c8c8; border-right: 1px solid #c8c8c8; border-bottom: 1px solid #7f7fbf; vertical-align: top; text-align: center; padding: 5px 7px; line-height: 13px; white-space: nowrap; }
table.rcount td.dt { padding: 7px 16px; }
table.rcount td.tm { text-align: right; padding-right: 10px; }
table.rcount tr:hover td { background: #f4f6ff; }
.rl-tbl td.ck, .rl-tbl th.ck { text-align: center; }
.rl-tbl tr.rgrp td { background: #e4e4f4; color: #000060; }
.rl-tbl td.neg { color: #0000c0; }
.rl-tbl td.pos { color: #c00000; }
.rbox { display: inline-block; width: 11px; height: 11px; border: 1px solid #555; background: #fff; vertical-align: -2px; font-size: 10px; line-height: 9px; text-align: center; }
.rtxt { margin: 0; padding: 6px 8px; background: #fff; font: bold 12px var(--mono); white-space: pre; min-height: 100%; box-sizing: border-box; }
.rtxt mark { background: #ccccff; }
.rcs-hdr { display: flex; align-items: center; gap: 20px; padding: 8px 10px 6px; font: bold 13px Tahoma, Arial; }
.rcs-hdr .sp { flex: 1; }
.rsplit { display: flex; flex: 1; min-height: 0; gap: 3px; padding: 0 3px 3px; }
.rsplit .tree { width: 150px; flex: none; }
.qtree .tn { padding-top: 2px; padding-bottom: 2px; font-size: 12px; }
.qtree .kw { margin-right: 8px; }
.qtree .kw.and { color: #ff0000; } .qtree .kw.or { color: #0000ff; } .qtree .kw.cons { color: #00b000; }
.qtree .ex { color: #000; margin-left: 8px; }
.qpane { display: flex; flex-direction: column; flex: 1; min-width: 0; }
.qpane select { height: 170px; width: 100%; font: bold 11px Tahoma, Arial; }
.qrows .jrow select, .qrows .jrow input { min-width: 0; }
.rhint { color: #333; font-weight: normal; padding: 2px 6px; }
`;

export function register(app) {
  APP = app;
  if (typeof document !== "undefined" && !document.getElementById("fsm-reports-css")) {
    const s = document.createElement("style");
    s.id = "fsm-reports-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  app.defineComponent("report", { label: "Reports", open: (apt, mode, opts = {}) => openReport(app, apt, mode || "LIVE", opts.report, opts) });
  app.defineComponent("query", { label: "Query Manager", open: (apt, mode) => openQueryManager(app, apt, mode || "LIVE") });
  // Keep the control times of the open data sets' flights, so landed / dropped flights keep them.
  app.on((what) => {
    if (what !== "feed" && what !== "hub" && what !== "cc") return;
    for (const s of app.S.shortcuts || []) if (s.mode === "LIVE") { try { remember(app, app.rows(s.apt)); } catch (_) {} }
  });
}

function openReport(app, apt, mode, id, opts) {
  if (!apt) { app.UI.infoBox("Select a data set first: open one with Open Data Set.", "FSM Error", "error"); return null; }
  if (COUNTS[id]) return openCount(app, apt, mode, id, opts);
  if (id === "compCtd" || id === "compEte" || id === "compCta" || id === "compSpurious" || id === "compCtf") return openCompliance(app, apt, mode, id, opts);
  if (id === "histProgram") return openHistogram(app, apt, mode, "program", opts);
  if (id === "histAbsolute") return openHistogram(app, apt, mode, "absolute", opts);
  if (id === "slotCarrier") return openSlotList(app, apt, mode, "carrier", opts);
  if (id === "slotCenter") return slotCenterDialog(app, apt, mode, opts);
  if (id === "carrierStats") return openCarrierStats(app, apt, mode, opts);
  if (LISTS[id]) return openListReport(app, apt, mode, id, LISTS[id], opts);
  app.UI.infoBox(`Report "${id}" is not available.`, "FSM Error", "error");
  return null;
}

/* ---------------------------------------------------------------- shared window plumbing */

const helpBox = (app, title, text) => app.UI.textBox(`Help: ${title}`, text, 560);
const winId = (key, apt, mode) => `rep-${key}-${apt || "ALL"}-${mode}`;
function hdrText(app, apt, extra = "") { return app.header(apt) + (extra ? "\u2003\u2003" + extra : ""); }
const repOpts = (app) => { const c = app.comp("report"); c.tol = c.tol || { ctd: 5, cta: 5, ete: 15 }; c.cols = c.cols || {}; return c; };
const keepScroll = (win, fn) => {
  const g = win.body.querySelector(".grow");
  const top = g ? g.scrollTop : 0, left = g ? g.scrollLeft : 0;
  fn();
  const g2 = win.body.querySelector(".grow");
  if (g2) { g2.scrollTop = top; g2.scrollLeft = left; }
};

/**
 * Open a report window. o: {key, apt, mode, label(st), w, h, x, y, icon, toolbar, menus(st, win),
 * compute(st) → data, render(st, win, data), st (initial state), tools(st, win, id) for toolbar clicks}.
 * Freeze Data keeps the data, header and title of the moment it was frozen.
 */
function reportWindow(app, o) {
  const st = { frozen: false, snap: null, name: null, ...(o.st || {}) };
  const title = () => {
    const t = app.title(st.name || o.label(st), o.apt, o.mode);
    return st.frozen ? `${st.snapTitle || t} : Frozen` : t;
  };
  st.data = () => (st.frozen && st.snap ? st.snap : o.compute(st));
  st.header = (extra = "") => (st.frozen && st.snapHeader ? st.snapHeader : hdrText(app, o.apt)) + (extra ? "\u2003\u2003" + extra : "");
  st.freeze = (win, on = !st.frozen) => {
    if (on) { st.snap = o.compute(st); st.snapTitle = app.title(st.name || o.label(st), o.apt, o.mode); st.snapHeader = hdrText(app, o.apt); }
    st.frozen = on;
    win.render();
  };
  st.title = title;
  const win = app.UI.openWindow({
    id: winId(o.key, o.apt, o.mode), title: title(), icon: o.icon || "&#128203;",
    w: o.w || 640, h: o.h || 460, x: o.x, y: o.y, data: { kind: o.kind || "report", apt: o.apt, mode: o.mode },
    menus: (w) => o.menus(st, w), toolbar: o.toolbar || "",
    render: (w) => {
      w.setTitle(title());
      let data;
      try { data = st.data(); } catch (e) { console.error("report data:", e); data = null; }
      keepScroll(w, () => o.render(st, w, data));
    },
  });
  st.win = win;
  if (o.toolbar && !win._repBound) {
    win._repBound = true;
    win.toolbar.addEventListener("click", (e) => {
      const b = e.target.closest("[data-tb]");
      if (b && !b.disabled) o.tools(st, win, b.dataset.tb);
    });
  }
  return win;
}
const fileMenu = (app, win, save) => ({ label: "File", items: () => [...save, { label: "Print", act: () => doPrint(app, win) }, "-", { label: "Close", act: () => win.close() }] });
function doPrint(app, win) {
  const g = win.body.querySelector("svg") ? win.body.querySelector("svg").outerHTML : win.body.querySelector("table, pre, .rtxt") ? (win.body.querySelector(".hdrBig, .rcs-hdr")?.outerHTML || "") + (win.body.querySelector("table, pre, .rtxt").outerHTML) : win.body.innerHTML;
  app.UI.printHtml(win.title || "FSM Report", g);
}
const fileName = (app, apt, kind, ext) => `${bare(apt).toLowerCase()}_${kind}_${ddhhmm(app.adl())}.${ext}`;

/* ---------------------------------------------------------------- counts */

/** Count list Display bases (Figure 21-1): id, label, airport-only, kinds. */
const BASES = [
  { id: "ETA", label: "ETA" }, { id: "BETA", label: "BETA" }, { id: "IGTA", label: "IGTA - Taxi" }, { id: "OCTA", label: "OCTA" },
  { id: "EAFT", label: "EAFT", off: "VATSIM flight plans carry no arrival fix times." }, { id: "DEP", label: "Departure" }, { id: "ARRDEP", label: "Arrival/Departure" },
  { id: "CTA", label: "CTA" }, { id: "ENTRY", label: "ENTRY", fea: true }, { id: "BENTRY", label: "BENTRY", fea: true }, { id: "IENTRY", label: "IENTRY", fea: true }, { id: "OENTRY", label: "OENTRY", fea: true },
];
const COUNTS = {
  countDemand: { label: "By Demand", display: true },
  countCenter: { label: "By Center", display: true, w: 980 },
  countCategory: { label: "By Aircraft Category", display: true },
  countClass: { label: "By Aircraft Class", display: true },
  countAfix: { label: "By Arrival Fix", display: true, w: 760 },
  countDfix: { label: "By Departure Fix", display: false, w: 820 },
  countUser: { label: "By User", display: true, w: 640 },
  countUnassigned: { label: "By Unassigned Slot", display: false },
};
/** Time of a record on a Display basis. */
export function basisTime(r, basis, taxi = TAXI_MIN) {
  const dep = r.kind === "dep";
  switch (basis) {
    case "DEP": return dep ? r.ctd ?? r.etd : null;
    case "ARRDEP": return dep ? r.ctd ?? r.etd : r.eta;
    case "BETA": return dep ? null : r.beta;
    case "IGTA": return dep || !ok(r.igta) ? null : r.igta - taxi * MIN;
    case "OCTA": return dep ? null : r.octa;
    case "CTA": return dep ? null : r.cta;
    default: return dep ? null : r.eta;
  }
}
/** The columns and key of one count list over `items`. */
export function countSpec(id, items, basis = "ETA") {
  switch (id) {
    case "countDemand":
      if (basis === "ARRDEP") return { columns: ["ARRIVAL", "DEPARTURE"], keyOf: (r) => (r.kind === "dep" ? "DEPARTURE" : "ARRIVAL") };
      if (basis === "DEP") return { columns: ["DEPARTURE"], keyOf: () => "DEPARTURE" };
      return { columns: ["ARRIVAL"], keyOf: () => "ARRIVAL" };
    case "countCenter": return { columns: [...COUNT_CENTERS, "ZZZ"], keyOf: (r) => centerKey(r.depCenter) };
    case "countCategory": return { columns: ["P", "T", "J", "U"], keyOf: (r) => (r.type ? r.cat || "U" : "U") };
    case "countClass": return { columns: ["S", "L", "H", "J", "U"], keyOf: (r) => r.cls || "U" };
    case "countUser": return { columns: ["F", "C", "G", "M", "T", "O", "U"], keyOf: (r) => r.user || "U" };
    case "countAfix": { const top = topKeys(items, (r) => r.afix, 11); return { columns: [...top, "Other"], keyOf: (r) => (top.includes(r.afix) ? r.afix : "Other") }; }
    case "countDfix": { const top = topKeys(items, (r) => r.dfix, 11); return { columns: [...top, "Other"], keyOf: (r) => (top.includes(r.dfix) ? r.dfix : "Other") }; }
    default: return { columns: ["UNASSIGNED SLOTS"], keyOf: () => "UNASSIGNED SLOTS" };
  }
}
const isNrp = (r) => /\bNRP\b/i.test(r.remarks || "");

/** The program slots of a data set and the CTAs that use them: {slots: [t], used: [t], src} or null. */
function programSlots(app, apt, mode, rows) {
  if (mode === "GDT") {
    const v = app.gdtView(apt);
    if (!v) return null;
    return { unassigned: v.model.unassigned || [], src: "GDT model" };
  }
  const g = app.programs(apt).find((p) => p.kind === "gdp" && !p.proposed);
  const gdt = g?.adv?.gdt;
  if (!g) return null;
  const start = +(gdt?.start || g.start), end = +(gdt?.end || g.end);
  const rates = gdt?.rates?.length ? gdt.rates : [app.aar(apt, Math.floor(start / HOUR) * HOUR)];
  const hours = Math.max(1, Math.ceil((end - start) / HOUR) + 1);
  const r = rates.length >= hours ? rates : [...rates, ...new Array(hours - rates.length).fill(rates[rates.length - 1])];
  const slots = buildSlots({ start, end, rates: r, reserve: gdt?.reserve || [], earliestRslotMin: gdt?.earliestRslotMin || 0, overflowHours: 0 }).filter((s) => !s.reserved && s.t < end).map((s) => s.t);
  const used = rows.filter((x) => x.kind === "arr" && !isCnx(x)).map((x) => (x.ctd ? x.ctaDep ?? x.cta : x.eta)).filter((t) => ok(t) && t >= start && t < end);
  return { unassigned: unassignedSlots(slots, used), src: "actual GDP" };
}

function openCount(app, apt, mode, id, opts) {
  const def = COUNTS[id];
  const c = repOpts(app);
  const gdtMode = mode === "GDT";
  const st0 = { basis: id === "countDfix" ? "DEP" : (c.basis?.[id] && !(gdtMode && /DEP/.test(c.basis[id])) ? c.basis[id] : "ETA"), binMin: 15 };
  const prefix = (st) => (st.basis === "DEP" ? "Departure Count List" : st.basis === "ARRDEP" ? "Count List" : "Arrival Count List");
  const compute = (st) => {
    const rows = reportRows(app, apt, mode).filter((r) => !isCnx(r));
    let items, timeOf = (r) => basisTime(r, st.basis);
    if (id === "countDfix") items = rows.filter((r) => r.kind === "dep");
    else if (id === "countUnassigned") {
      const ps = programSlots(app, apt, mode, rows);
      items = (ps?.unassigned || []).map((t) => ({ t }));
      timeOf = (x) => x.t;
      st.src = ps ? ps.src : null;
    } else if (st.basis === "ARRDEP") items = rows;
    else if (st.basis === "DEP") items = rows.filter((r) => r.kind === "dep");
    else items = rows.filter((r) => r.kind === "arr");
    const spec = countSpec(id, items, st.basis);
    const rng = countRange(items.map(timeOf), app.adl());
    return countTable(items, { ...rng, ...spec, timeOf, nrpOf: isNrp, binMin: st.binMin, other: spec.columns.includes("Other") ? "Other" : null });
  };
  const basisLabel = (st) => (BASES.find((b) => b.id === st.basis) || BASES[0]).label;
  const display = (st) => `Display Mode: ${mode === "GDT" ? "GDT" : "LIVE"} (${basisLabel(st)})`;
  const unassigned = id === "countUnassigned";
  return reportWindow(app, {
    key: id, apt, mode, w: def.w || 620, h: 560, icon: "&#128203;", st: st0, x: opts.x, y: opts.y,
    label: (st) => `${prefix(st)} (${def.label})`,
    toolbar: app.UI.toolBtn("save", app.UI.ICON.save, "Save As") + app.UI.toolBtn("print", app.UI.ICON.print, "Print") +
      (unassigned ? `<span class="jtbSep"></span>` + [15, 30, 60].map((b) => app.UI.toolBtn("bin" + b, String(b), `${b}-minute bins`, b === 15)).join("") : ""),
    tools: (st, win, t) => {
      if (t === "save") saveCount(app, st, win, display(st));
      else if (t === "print") doPrint(app, win);
      else if (t.startsWith("bin")) {
        st.binMin = +t.slice(3);
        for (const b of win.toolbar.querySelectorAll("[data-tb^=bin]")) b.classList.toggle("on", b.dataset.tb === t);
        if (st.frozen) st.snap = null, st.frozen = false;
        win.render();
      }
    },
    menus: (st, win) => [
      fileMenu(app, win, [{ label: "Save As", act: () => saveCount(app, st, win, display(st)) }]),
      { label: "View", items: () => [{ label: "Freeze Data", chk: st.frozen, act: () => st.freeze(win) }] },
      ...(def.display ? [{ label: "Display", items: () => BASES.map((b) => ({
        label: b.label, radio: true, chk: st.basis === b.id,
        off: !!b.fea || !!b.off || (gdtMode && (b.id === "DEP" || b.id === "ARRDEP")),
        title: b.fea ? "FEA/FCA data sets only" : b.off || (gdtMode && /DEP/.test(b.id) ? "GDT Mode count lists show arriving flights only" : ""),
        act: () => { st.basis = b.id; (c.basis = c.basis || {})[id] = b.id; app.save(); st.frozen = false; win.render(); },
      })) }] : []),
      { label: "Help", items: [{ label: "Counts", act: () => helpBox(app, "Counts", COUNT_HELP) }] },
    ],
    compute,
    render: (st, win, tb) => {
      if (!tb) { win.body.innerHTML = `<div class="note" style="padding:10px">No data.</div>`; return; }
      const cols = [...tb.columns, ...(tb.withTotal ? ["TOTAL"] : [])];
      const body = tb.blocks.map((bl) => {
        const cells = cols.map((_, i) => {
          const isT = i === tb.columns.length;
          const vals = [...tb.labels.map((_, k) => (isT ? bl.binTotals[k] : bl.bins[k][i])), isT ? bl.totalAll : bl.total[i], ...(unassigned ? [] : [isT ? bl.nrpAll : bl.nrp[i]])];
          return `<td>${vals.join("<br>")}</td>`;
        }).join("");
        return `<tr><td class="dt">${ddSlashHhmm(bl.hour)}</td><td class="tm">${[...tb.labels, "Total", ...(unassigned ? [] : ["NRP"])].join("<br>")}</td>${cells}</tr>`;
      }).join("");
      const note = unassigned && !st.src ? `<div class="rhint">${esc(bare(apt))} has no ${mode === "GDT" ? "modeled program (run Model in GDT Setup)" : "actual GDP"}: no slots to count.</div>` : "";
      win.body.innerHTML = `<div class="fill"><div class="hdrBig rc-hdr">${esc(st.header(display(st)))}</div>${note}
        <div class="grow"><table class="rcount"><thead><tr><th>DATE</th><th>TIME</th>${cols.map((c2) => `<th>${esc(c2)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div></div>`;
    },
  });
}
function saveCount(app, st, win, display) {
  const tb = st.data();
  app.UI.download(fileName(app, win.data.apt, "counts", "txt"), countText(tb, { title: st.title(), header: st.header(display), nrp: !/Unassigned/.test(st.title()) }));
}
const COUNT_HELP = `COUNT LISTS (FSM User's Guide, Chapter 21)

Counts give the number of flights in 15-minute bins with a Total for each hour, and the number of
National Route Program (NRP, from the flight plan remarks) flights in each hour.

By Demand            arrival demand (or departures with Display > Departure).
By Center            by departure center: Canadian then US centers; ZZZ = any other center.
By Aircraft Category P propeller, T turboprop, J jet, U unknown.
By Aircraft Class    S small, L large, H heavy, J super (jumbo), U unknown.
By Arrival Fix       the airport's arrival fixes from the filed routes, plus Other.
By Departure Fix     top 11 departure fixes plus Other, by ETD.
By User              F freight/cargo, C air carrier, G general aviation, M military, T air taxi, O other, U unknown.
By Unassigned Slot   program slots no flight uses (actual GDP, or the GDT model); 15/30/60-minute bins.

View > Freeze Data stops the list updating with each ADL. Display chooses the time the flights
are counted by: ETA, BETA, IGTA - Taxi, OCTA, Departure, Arrival/Departure, CTA. ENTRY times apply
to FEA/FCA data sets only. In GDT Mode count lists show arriving flights only, at their modeled times.`;

/* ---------------------------------------------------------------- flight list reports */

const box = (on) => `<span class="rbox">${on ? "&#10003;" : ""}</span>`;
const majorOf = (r) => (!r.major || r.major === "GA" ? "Other" : r.major);
const signCls = (v) => (v == null ? "" : v < 0 ? "neg" : v > 0 ? "pos" : "");
/** Flight list columns (Chapter 6 / 21 names). */
const COL = {
  acid: { label: "ACID", fmt: (r) => r.acid || r.cs },
  major: { label: "MAJOR", fmt: majorOf },
  type: { label: "TYPE", fmt: (r) => r.type || "-" },
  orig: { label: "ORIG", fmt: (r) => r.orig || "-" },
  dest: { label: "DEST", fmt: (r) => r.newDest || r.dest || "-" },
  dcentr: { label: "DCENTR", fmt: (r) => r.depCenter || "-" },
  acentr: { label: "ACENTR", fmt: (r) => r.arrCenter || "-" },
  etd: { label: "ETD", fmt: (r) => preTime(r.etdPre, r.ctd && !r.active ? r.ctd : r.etd), sort: (r) => (r.ctd && !r.active ? r.ctd : r.etd) },
  eta: { label: "ETA", fmt: (r) => preTime(r.etaPre, r.eta), sort: (r) => r.eta },
  entry: { label: "ENTRY", fmt: () => "-", sort: () => null },
  artd: { label: "ARTD", fmt: (r) => dt(r.artd), sort: (r) => r.artd },
  arta: { label: "ARTA", fmt: (r) => dt(r.arta), sort: (r) => r.arta },
  ctd: { label: "CTD", fmt: (r) => dt(r.ctd), sort: (r) => r.ctd },
  cta: { label: "CTA", fmt: (r) => dt(r.ctaDep ?? r.cta), sort: (r) => r.ctaDep ?? r.cta },
  octd: { label: "OCTD", fmt: (r) => dt(r.octd), sort: (r) => r.octd },
  octa: { label: "OCTA", fmt: (r) => dt(r.octa), sort: (r) => r.octa },
  sgtd: { label: "SGTD", fmt: () => "-", sort: () => null },
  sgta: { label: "SGTA", fmt: () => "-", sort: () => null },
  pgtd: { label: "PGTD", fmt: (r) => dt(r.pgtd), sort: (r) => r.pgtd },
  lrtd: { label: "LRTD", fmt: () => "-", sort: () => null },
  lrta: { label: "LRTA", fmt: () => "-", sort: () => null },
  lgtd: { label: "LGTD", fmt: () => "-", sort: () => null },
  lgta: { label: "LGTA", fmt: () => "-", sort: () => null },
  igtd: { label: "IGTD", fmt: (r) => dt(r.igtd), sort: (r) => r.igtd },
  igta: { label: "IGTA", fmt: (r) => dt(r.igta), sort: (r) => r.igta },
  oetd: { label: "OETD", fmt: (r) => dt(r.oetd), sort: (r) => r.oetd },
  oeta: { label: "OETA", fmt: (r) => dt(r.oeta), sort: (r) => r.oeta },
  oentry: { label: "OENTRY", fmt: () => "-", sort: () => null },
  betd: { label: "BETD", fmt: (r) => dt(r.betd), sort: (r) => r.betd },
  beta: { label: "BETA", fmt: (r) => dt(r.beta), sort: (r) => r.beta },
  ertd: { label: "ERTD", fmt: (r) => dt(r.ertd), sort: (r) => r.ertd },
  erta: { label: "ERTA", fmt: (r) => dt(r.erta), sort: (r) => r.erta },
  ete: { label: "ETE", fmt: (r) => r.ete ?? "-", align: "r", sort: (r) => r.ete },
  ltod: { label: "LTOD", fmt: (r) => r.ltod ?? "-", align: "r", sort: (r) => r.ltod },
  etdOetd: { label: "ETD-OETD", align: "r", fmt: (r) => r.surf ?? "-", sort: (r) => r.surf },
  absDelay: { label: "AbsDelay", align: "r", fmt: (r) => r.absDelay ?? 0, sort: (r) => r.absDelay },
  progDelay: { label: "PrgDelay", align: "r", fmt: (r) => r.progDelay ?? 0, sort: (r) => r.progDelay },
  schedVar: { label: "SchedVar", align: "r", fmt: (r) => r.sv ?? "-", sort: (r) => r.sv },
  ertaCta: { label: "ERTA-CTA", align: "r", fmt: (r) => r.ertaCta ?? "-", sort: (r) => r.ertaCta, cls: (r) => signCls(r.ertaCta) },
  ctlType: { label: "CTL_TYPE", fmt: (r) => r.ctlType || "-" },
  status: { label: "STATUS", fmt: (r) => r.status || "-" },
  delayStatus: { label: "DLY_STAT", fmt: (r) => r.delayStatus || "-" },
  cnx: { label: "CNX", fmt: (r) => r.cnx || "-" },
  cnxAt: { label: "CNX_TIME", fmt: (r) => dt(r.cnxAt), sort: (r) => r.cnxAt },
  rmk: { label: "RMK", fmt: (r) => (r.priority ? "LFG" : "") || (/\bDVT\b/i.test(r.remarks || "") ? "DVT" : "-") },
  remarks: { label: "REMARKS", fmt: (r) => (r.remarks || "").slice(0, 60) || "-" },
  slHold: { label: "SL_HOLD", fmt: () => "-" },
  aslot: { label: "ASLOT", fmt: (r) => r.aslot || "-" },
  ux: { label: "UX", html: () => box(false), fmt: () => "", ck: true },
  fx: { label: "FX", html: () => box(false), fmt: () => "", ck: true },
  rz: { label: "RZ", html: () => box(false), fmt: () => "", ck: true },
  cc: { label: "CC", html: (r) => box(r.alarms?.CC), fmt: (r) => (r.alarms?.CC ? "Y" : ""), ck: true },
  ec: { label: "EC", html: (r) => box(r.alarms?.EC), fmt: (r) => (r.alarms?.EC ? "Y" : ""), ck: true },
  ea: { label: "EA", html: (r) => box(r.alarms?.EA), fmt: (r) => (r.alarms?.EA ? "Y" : ""), ck: true },
  sf: { label: "SF", html: (r) => box(r.alarms?.SF), fmt: (r) => (r.alarms?.SF ? "Y" : ""), ck: true },
  cf: { label: "CF", html: (r) => box(r.alarms?.CF), fmt: (r) => (r.alarms?.CF ? "Y" : ""), ck: true },
  tod: { label: "TOD", html: (r) => box(r.delayStatus === "TOD"), fmt: (r) => (r.delayStatus === "TOD" ? "Y" : ""), ck: true },
  tocnx: { label: "ToCnx", html: (r) => box(r.cnx === "TO"), fmt: (r) => (r.cnx === "TO" ? "Y" : ""), ck: true },
  artaCta: { label: "ARTA-CTA", align: "r", fmt: (r) => r.dCta ?? "-", sort: (r) => r.dCta, cls: (r) => signCls(r.dCta) },
  artdCtd: { label: "ARTD-CTD", align: "r", fmt: (r) => r.dCtd ?? "-", sort: (r) => r.dCtd, cls: (r) => signCls(r.dCtd) },
  aete: { label: "AETE", align: "r", fmt: (r) => r.eteA ?? "-", sort: (r) => r.eteA },
  oete: { label: "OETE", align: "r", fmt: (r) => r.eteP ?? "-", sort: (r) => r.eteP },
  eteDiff: { label: "AETE-OETE", align: "r", fmt: (r) => r.eteD ?? "-", sort: (r) => r.eteD, cls: (r) => signCls(r.eteD) },
  gcd: { label: "GCD", align: "r", fmt: (r) => r.gcd ?? "-", sort: (r) => r.gcd },
  route: { label: "ROUTE", fmt: (r) => (r.route || "").slice(0, 80) || "-" },
};
const ALL_COLS = Object.keys(COL);

/**
 * Flight-list style reports (Section 21: Flight List format). rows(app, apt, mode, st) → records;
 * cols: default column ids; arrDep: View > Arrival Data / Departure Data apply.
 */
const LISTS = {
  surfaceDelay: {
    label: "Surface Delay Report", help: "Surface Delay", arrDep: true, dep: true,
    cols: ["acid", "orig", "dest", "dcentr", "acentr", "etdOetd", "etd", "entry", "oetd", "oentry", "absDelay"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => !r.active && !isCnx(r) && !isLanded(r)).map((r) => {
      const etd = r.ctd ?? r.etd;
      return { ...r, surf: ok(etd) && ok(r.oetd) ? Math.max(0, Math.round((etd - r.oetd) / MIN)) : null };
    }).filter((r) => (r.surf || 0) > 0 || r.ctd || r.delayStatus),
    sort: { id: "etdOetd", dir: -1 },
    text: "Ground delay imposed on flights that have not departed: ETD - OETD (CTD - OETD for controlled flights) and the Absolute Delay, for arriving flights and, with View > Departure Data, departing flights.",
  },
  priority: {
    label: "Priority Report", help: "Priority", arrDep: true,
    cols: ["acid", "major", "orig", "dest", "dcentr", "acentr", "etd", "eta", "sgtd", "sgta", "igtd", "igta", "rmk", "remarks"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => r.priority || /\bDVT\b/i.test(r.remarks || "")),
    text: "Flights tagged LFG (Lifeguard / MEDEVAC, from STS/MEDEVAC, LIFEGUARD or MEDEVAC in the remarks) or DVT (Diversion Recovery).",
  },
  tod: {
    label: "Time Out Delay Report", help: "Time Out", arrDep: true,
    cols: ["acid", "major", "orig", "dest", "etd", "eta", "sgtd", "sgta", "lrtd", "lrta", "lgtd", "lgta", "tod", "pgtd", "oetd", "ltod"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => !r.active && r.delayStatus === "TOD"),
    text: "All inactive flights (ETD prefix not E or A) with delay status TOD: the flight's original ETD passed more than 5 minutes ago and it has not taken off, so its ETD keeps moving. LTOD = length of the time-out delay in minutes.",
  },
  toc: {
    label: "Time Out Cancel Report", help: "Time Out Cancel", arrDep: true,
    cols: ["acid", "major", "orig", "dest", "etd", "eta", "sgtd", "sgta", "lrtd", "lrta", "lgtd", "lgta", "tocnx", "cnxAt"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => isCnx(r) && r.cnx === "TO"),
    text: "All flights with cancellation status Time Out Cancelled (ToCnx): the flight plan left the VATSIM network before the flight arrived.",
  },
  slotHold: {
    label: "Slot Hold Report", help: "Slot Hold", arrDep: true,
    cols: ["acid", "major", "orig", "dest", "etd", "eta", "ctd", "cta", "slHold", "aslot", "ux", "fx", "rz"],
    rows: () => [],
    text: "Cancelled flights whose slot hold flag is Y (the slot is kept out of compression). VATSIM has no airline slot holds, so this list is always empty.",
  },
  subOpp: {
    label: "Sub Opportunities Report", help: "Sub Opportunities", noHdr: true, noColsBtn: true, footer: (n) => `${n} Flights`,
    cols: ["acid", "type", "orig", "dest", "ertd", "erta", "cta", "ertaCta", "schedVar"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => r.kind === "arr" && !isCnx(r) && !isLanded(r)).map((r) => {
      const erta = r.active ? null : app.D.etas?.get(r.cs) ?? null;
      const ertd = r.active ? null : r.etd;
      const cta = r.ctaDep ?? r.cta;
      return { ...r, erta, ertd, ertaCta: ok(erta) && ok(cta) && r.ctd ? Math.round((erta - cta) / MIN) : null, sv: scheduleVariation(r) };
    }),
    sort: { id: "acid", dir: 1 },
    text: "Helps find substitution opportunities. ERTD / ERTA are the earliest times the flight could depart and arrive (on VATSIM: its uncontrolled estimates). ERTA-CTA < 0: the flight could arrive before its slot; > 0: it cannot make its slot. SchedVar = ETA - (IGTA - taxi).",
  },
  dropOut: {
    label: "Uncontrolled Drop Out Report", help: "Uncontrolled Drop Out", tree: true,
    cols: ["acid", "orig", "dest", "dcentr", "acentr", "etd", "eta", "pgtd"],
    rows: (app, apt, mode) => reportRows(app, apt, mode).filter((r) => isCnx(r) && (r.cnx === "DV" || r.drop)).map((r) => {
      const now = app.D.byCs?.get(r.cs);
      return { ...r, newDest: now?.arr || r.dest };
    }),
    sort: { id: "dcentr", dir: 1 },
    text: "Flights that rerouted out of the data set without being controlled: on VATSIM, flights whose flight plan destination changed away from this airport (DV). Grouped by departure center; DEST shows the new destination.",
  },
};

/** Compliance reports (Section 21: Compliance Flight Lists). */
const COMPLIANCE = {
  compCtd: { label: "CTD Compliance", alarm: "EC", cols: ["acid", "major", "orig", "dest", "etd", "eta", "entry", "ec", "artd", "arta", "ctd", "cta", "artdCtd"], diff: "artdCtd", tol: "ctd" },
  compEte: { label: "ETE Compliance", alarm: "EA", cols: ["acid", "major", "orig", "dest", "etd", "eta", "entry", "ea", "artd", "arta", "octd", "octa", "aete", "oete", "eteDiff"], diff: "eteDiff", tol: "ete" },
  compCta: { label: "CTA Compliance", alarm: "CC", cols: ["acid", "major", "orig", "dest", "etd", "eta", "entry", "cc", "artd", "arta", "ctd", "cta", "artaCta"], diff: "artaCta", tol: "cta" },
  compSpurious: { label: "Spurious Flight", alarm: "SF", cols: ["acid", "major", "orig", "dest", "etd", "eta", "entry", "sf", "ctd", "cta", "cnx", "cnxAt"], tol: null },
  compCtf: { label: "Cancel That Flew", alarm: "CF", cols: ["acid", "major", "orig", "dest", "etd", "eta", "entry", "cf", "artd", "ctd", "cta", "cnx", "cnxAt", "status"], tol: null },
};

/**
 * The compliance alarms of one (enriched) arrival record: {alarms: {EC, CC, EA, SF, CF}, dCtd, dCta,
 * eteA, eteP, eteD}. `back`: the flight is in the feed again (cancelled but flew). tol: {ctd, cta, ete}.
 */
export function complianceOf(r, tol = { ctd: 5, cta: 5, ete: 15 }, back = null) {
  const out = { alarms: {} };
  const ctd = r.ctd ?? r.octd ?? null;
  const c1 = ctd ? ctdCompliance(ctd, r.artd, tol.ctd) : null;
  if (c1) { out.dCtd = c1.diff; out.alarms.EC = c1.alarm; }
  const cta = r.ctaDep ?? r.cta ?? null;
  const c2 = r.ctd || r.octd ? ctaCompliance(cta, r.arta, tol.cta) : null;
  if (c2) { out.dCta = c2.diff; out.alarms.CC = c2.alarm; }
  if (r.status !== "CNX") {
    const c3 = eteCompliance(r, tol.ete);
    if (c3) { out.eteA = c3.actual; out.eteP = c3.planned; out.eteD = c3.diff; out.alarms.EA = c3.alarm; }
  }
  if (r.status === "CNX") {
    out.alarms.SF = !!(r.prefileOnly && (r.ctd || r.octd));
    out.alarms.CF = r.cnx === "TO" && !!back && (back.air || back.arrived);
  }
  return out;
}

function openCompliance(app, apt, mode, id, opts) {
  const def = COMPLIANCE[id];
  const c = repOpts(app);
  const list = {
    label: def.label, help: def.label, cols: def.cols, arrDep: false, complianceId: id,
    rows: (app2, apt2, mode2, st) => {
      const rows = reportRows(app, apt, mode).filter((r) => r.kind === "arr");
      const out = [];
      for (const r of rows) {
        const back = isCnx(r) ? app.D.byCs?.get(r.cs) : null;
        const x = { ...r, ...complianceOf(r, c.tol, back && !back.prefile ? back : null) };
        if (id === "compCtd" && x.dCtd == null) continue;
        if (id === "compCta" && x.dCta == null) continue;
        if (id === "compEte" && x.eteD == null) continue;
        if ((id === "compSpurious" || id === "compCtf") && !isCnx(r)) continue;
        if (!st.showAll && !x.alarms[def.alarm]) continue;
        out.push(x);
      }
      return out;
    },
    viewExtra: (st, win) => [
      "-",
      { label: "Show All Evaluated Flights", chk: !!st.showAll, act: () => { st.showAll = !st.showAll; st.frozen = false; win.render(); } },
      ...(def.tol ? [{ label: `Compliance Window (\u00B1${c.tol[def.tol]} min)...`, act: async () => {
        const v = await app.UI.inputBox(`${def.alarm} alarm when the difference is more than (minutes):`, String(c.tol[def.tol]), "Compliance Window");
        if (v == null || !(+v >= 0)) return;
        c.tol[def.tol] = Math.round(+v);
        app.save();
        st.frozen = false;
        win.render();
      } }] : []),
    ],
    text: COMPLIANCE_HELP[id],
  };
  return openListReport(app, apt, mode, id, list, opts);
}
const COMPLIANCE_HELP = {
  compCtd: "CTD compliance (EC alarm): a controlled flight departed (ARTD = the time it was first seen airborne) more than 5 minutes before or after its CTD (EDCT). View > Compliance Window changes the tolerance.",
  compEte: "ETE compliance (EA alarm): the actual flight time (ARTA - ARTD) differs from the original controlled flight time (OCTA - OCTD), or for uncontrolled flights from the original ETE (OETA - OETD), by more than 15 minutes. Only flights seen both departing and landing can be checked.",
  compCta: "CTA compliance (CC alarm): a controlled flight landed (ARTA) more than 5 minutes before or after its CTA (the CTA it had when it departed).",
  compSpurious: "Spurious Flight (SF alarm): a cancellation of a flight that never existed. On VATSIM: a prefiled flight plan that held a CTD and was withdrawn without ever connecting (a placeholder holding a slot).",
  compCtf: "Cancel That Flew (CF alarm): a flight that FSM time-out cancelled (its flight plan left the network) and that is flying again without being reinstated in the data set.",
};

/**
 * A Flight List window for a report (Chapter 6 menus: File, View, Flight List, Help). Row numbers,
 * sortable headers, click to select, double-click for Flight Info, footer "Total flights: N".
 */
function openListReport(app, apt, mode, key, def, opts = {}) {
  const c = repOpts(app);
  const saved = c.cols[key];
  const st0 = { arr: true, dep: !!def.depDefault, sort: def.sort || null, sel: new Set(), cols: saved && saved.length ? saved.filter((x) => COL[x]) : [...def.cols], filter: null, group: def.tree ? "dcentr" : null, treeSel: "ALL" };
  const compute = (st) => {
    let rows = def.rows(app, apt, mode, st);
    if (def.arrDep) rows = rows.filter((r) => (r.kind === "dep" ? st.dep : st.arr));
    if (st.filter) { const now = app.adl(); rows = rows.filter((r) => evalFilter(st.filter, r, now)); }
    return rows;
  };
  const tb = app.UI.toolBtn("save", app.UI.ICON.save, "Save As") + app.UI.toolBtn("print", app.UI.ICON.print, "Print") +
    (def.noColsBtn ? "" : app.UI.toolBtn("cols", "&#9638;", "Add/Remove Columns"));
  return reportWindow(app, {
    key, apt, mode, w: opts.w || def.w || 860, h: opts.h || 480, x: opts.x, y: opts.y, icon: "&#128203;", st: st0, kind: def.kind || "report",
    label: () => def.label, toolbar: tb,
    tools: (st, win, t) => {
      if (t === "save") saveList(app, st, win, def, "csv");
      else if (t === "print") doPrint(app, win);
      else if (t === "cols") columnsDialog(app, st, win, key, def);
    },
    menus: (st, win) => [
      fileMenu(app, win, [{ label: "Save As CSV", act: () => saveList(app, st, win, def, "csv") }, { label: "Save As Text", act: () => saveList(app, st, win, def, "txt") }]),
      { label: "View", items: () => [
        { label: "Rename Window", act: async () => { const n = await app.UI.inputBox("Please enter a name for the window:", st.name || def.label, "Rename Window"); if (n) { st.name = n; win.render(); } } },
        { label: "Arrival Data", chk: st.arr, off: !def.arrDep, act: () => { st.arr = !st.arr; st.frozen = false; win.render(); } },
        { label: "Departure Data", chk: st.dep, off: !def.arrDep, act: () => { st.dep = !st.dep; st.frozen = false; win.render(); } },
        { label: "Add/Remove Columns", act: () => columnsDialog(app, st, win, key, def) },
        { label: "Group Flights", sub: [{ label: "None", radio: true, chk: !st.group, act: () => { st.group = null; win.render(); } },
          ...["dcentr", "acentr", "major", "orig", "dest", "type"].map((g) => ({ label: COL[g].label, radio: true, chk: st.group === g, act: () => { st.group = g; st.treeSel = "ALL"; win.render(); } }))] },
        { label: "Sort Flights", sub: st.cols.map((id) => ({ label: COL[id].label, radio: true, chk: st.sort?.id === id, act: () => { st.sort = { id, dir: st.sort?.id === id ? -st.sort.dir : 1 }; win.render(); } })) },
        { label: "Apply Filter", sub: () => filterMenu(app, (node) => { st.filter = node; st.frozen = false; win.render(); }) },
        { label: "Clear Filter", off: !st.filter, act: () => { st.filter = null; st.frozen = false; win.render(); } },
        "-",
        { label: "Flight Info", off: !st.sel.size, act: () => app.flightInfo([...st.sel][0], apt, mode) },
        { label: "Flight Detail", off: !st.sel.size || !app.comps.has("flightDetail"), act: () => app.openComponent("flightDetail", apt, mode, { cs: [...st.sel][0] }) },
        ...(def.viewExtra ? def.viewExtra(st, win) : []),
      ] },
      { label: "Flight List", items: () => [
        { label: "Freeze Data", chk: st.frozen, act: () => st.freeze(win) },
        { label: "Data/Filter Display", act: () => app.UI.infoBox(`Data set: ${bare(apt)} ${mode}\nData: ${def.arrDep ? [st.arr ? "Arrivals" : "", st.dep ? "Departures" : ""].filter(Boolean).join(" + ") || "None" : "Arrivals"}\nFilter: ${st.filter ? filterSummary(st.filter) : "None"}\n${st.frozen ? "Frozen at " + (st.snapTitle || "") : "Updates with each ADL"}`, "Data/Filter Display") },
        { label: "Set Time", off: true },
        { label: "Search By Callsign", act: async () => {
          const q = (await app.UI.inputBox("Callsign:", "", "Search By Callsign"))?.trim().toUpperCase();
          if (!q) return;
          const hit = st.data().find((r) => r.cs === q) || st.data().find((r) => r.cs.includes(q));
          if (!hit) { app.UI.infoBox(`${q} is not in this list.`, "Search By Callsign"); return; }
          st.sel = new Set([hit.cs]); st.treeSel = "ALL"; win.render();
          win.body.querySelector("tr.sel")?.scrollIntoView({ block: "center" });
        } },
      ] },
      { label: "Help", items: [{ label: def.help || def.label, act: () => helpBox(app, def.help || def.label, `${def.label.toUpperCase()}\n\n${def.text || ""}\n\nDouble-click a flight for Flight Info. Click a column heading to sort. View > Add/Remove Columns chooses the columns; View > Apply Filter applies a Query Manager filter; Flight List > Freeze Data stops the list updating with each ADL.`) }] },
    ],
    compute,
    render: (st, win, rows) => renderList(app, st, win, def, rows || [], apt, mode),
  });
}

function sortList(rows, sort) {
  const cdef = sort && COL[sort.id];
  if (!cdef) return rows;
  const key = cdef.sort || cdef.fmt;
  return [...rows].sort((a, b) => {
    let x = key(a), y = key(b);
    if (x === "-") x = null;
    if (y === "-") y = null;
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * (sort.dir || 1);
  });
}
function groupKey(r, g) { const c2 = COL[g]; return c2 ? String(c2.fmt(r) || "-") : "-"; }

function renderList(app, st, win, def, rowsIn, apt, mode) {
  let rows = sortList(rowsIn, st.sort);
  const cols = st.cols.map((id) => ({ id, ...COL[id] }));
  let tree = "";
  if (def.tree) {
    const by = new Map();
    for (const r of rows) { const k = groupKey(r, st.group || "dcentr"); by.set(k, (by.get(k) || 0) + 1); }
    const keys = [...by.keys()].sort();
    tree = `<div class="tree">
      <div class="tn${st.treeSel === "ALL" ? " sel" : ""}" data-tk="ALL"><span class="tg">&#9662;</span>&#128193; "ALL" (${rows.length})</div>
      ${keys.map((k) => `<div class="tn${st.treeSel === k ? " sel" : ""}" style="--lv:1" data-tk="${esc(k)}"><span class="tg"></span>&#128193; ${esc(k)} (${by.get(k)})</div>`).join("")}</div>`;
    if (st.treeSel !== "ALL") rows = rows.filter((r) => groupKey(r, st.group || "dcentr") === st.treeSel);
  } else if (st.group) {
    rows = [...rows].sort((a, b) => groupKey(a, st.group).localeCompare(groupKey(b, st.group)));
  }
  const head = `<tr><th class="rn" style="width:34px"></th>${cols.map((c2) => `<th data-col="${c2.id}" class="${st.sort?.id === c2.id ? "sorted" : ""}${c2.ck ? " ck" : ""}">${esc(c2.label)}${st.sort?.id === c2.id ? (st.sort.dir < 0 ? " &#9660;" : " &#9650;") : ""}</th>`).join("")}</tr>`;
  let body = "", n = 0, lastG = null;
  for (const r of rows) {
    if (st.group && !def.tree) {
      const g = groupKey(r, st.group);
      if (g !== lastG) { const cnt = rows.filter((x) => groupKey(x, st.group) === g).length; body += `<tr class="rgrp"><td colspan="${cols.length + 1}">${esc(COL[st.group].label)}: ${esc(g)} (${cnt})</td></tr>`; lastG = g; }
    }
    n++;
    body += `<tr data-cs="${esc(r.cs)}" class="${st.sel.has(r.cs) ? "sel" : ""}"><td class="num">${n}</td>${cols.map((c2) => `<td class="${c2.align === "r" ? "r" : ""}${c2.ck ? " ck" : ""} ${c2.cls ? c2.cls(r) : ""}">${c2.html ? c2.html(r) : esc(c2.fmt(r))}</td>`).join("")}</tr>`;
  }
  const empty = !rows.length ? `<div class="rhint" style="padding:8px">No flights.</div>` : "";
  const total = def.footer ? def.footer(rows.length) : `Total flights: ${rows.length}${st.sel.size ? `\u2003Selected flights: ${st.sel.size}` : ""}${st.filter ? `\u2003Filter: ${esc(st.filter.name)}` : ""}`;
  const table = `<table class="jtable rl-tbl"><thead>${head}</thead><tbody>${body}</tbody></table>${empty}`;
  win.body.innerHTML = `<div class="fill">${def.noHdr ? "" : `<div class="hdrBig">${esc(st.header())}</div>`}
    ${def.tree ? `<div class="jrow" style="padding:0 6px"><button class="jbtn sm" data-grp="1">${esc(COL[st.group || "dcentr"].label)}</button></div><div class="rsplit">${tree}<div class="grow" style="border:1px solid var(--panel-lo)">${table}</div></div>` : `<div class="grow">${table}</div>`}
    <div class="foot">${total}</div></div>`;
  if (!win._listBound) {
    win._listBound = true;
    win.body.addEventListener("click", (e) => {
      const S = win._st;
      const th = e.target.closest("th[data-col]");
      if (th) { const id = th.dataset.col; S.sort = { id, dir: S.sort?.id === id ? -S.sort.dir : 1 }; win.render(); return; }
      const tk = e.target.closest("[data-tk]");
      if (tk) { S.treeSel = tk.dataset.tk; win.render(); return; }
      if (e.target.closest("[data-grp]")) {
        const r = e.target.getBoundingClientRect();
        app.UI.showMenu(r.left, r.bottom, ["dcentr", "acentr", "major", "orig"].map((g) => ({ label: COL[g].label, radio: true, chk: S.group === g, act: () => { S.group = g; S.treeSel = "ALL"; win.render(); } })));
        return;
      }
      const tr = e.target.closest("tr[data-cs]");
      if (tr) {
        const cs = tr.dataset.cs;
        if (e.ctrlKey || e.metaKey) { if (S.sel.has(cs)) S.sel.delete(cs); else S.sel.add(cs); } else S.sel = new Set([cs]);
        for (const x of win.body.querySelectorAll("tr[data-cs]")) x.classList.toggle("sel", S.sel.has(x.dataset.cs));
        const f = win.body.querySelector(".foot");
        if (f && !win._def.footer) f.textContent = `Total flights: ${win.body.querySelectorAll("tr[data-cs]").length}${S.sel.size ? `\u2003Selected flights: ${S.sel.size}` : ""}${S.filter ? `\u2003Filter: ${S.filter.name}` : ""}`;
      }
    });
    win.body.addEventListener("dblclick", (e) => {
      const tr = e.target.closest("tr[data-cs]");
      if (tr) app.flightInfo(tr.dataset.cs, win.data.apt === "ALL" ? undefined : win.data.apt, win.data.mode);
    });
  }
  win._st = st;
  win._def = def;
}

function columnsDialog(app, st, win, key, def) {
  const avail = [...new Set([...def.cols, ...ALL_COLS])];
  app.UI.dialog({
    title: "Add/Remove Columns", w: 470,
    html: `<div class="note" style="margin-bottom:4px">Columns shown in ${esc(def.label)}:</div><div style="columns:4;background:#fff;border:1px solid #7a7a7a;padding:4px;max-height:330px;overflow:auto">${avail.map((id) => `<label style="display:block"><input type="checkbox" data-c="${id}"${st.cols.includes(id) ? " checked" : ""}> ${esc(COL[id].label)}</label>`).join("")}</div>`,
    buttons: [
      { label: "OK", def: true, act: (d) => {
        const on = [...d.body.querySelectorAll("[data-c]")].filter((x) => x.checked).map((x) => x.dataset.c);
        st.cols = [...st.cols.filter((x) => on.includes(x)), ...on.filter((x) => !st.cols.includes(x))];
        if (!st.cols.length) st.cols = [...def.cols];
        repOpts(app).cols[key] = st.cols; app.save(); win.render();
      } },
      { label: "Default", act: (d) => { for (const x of d.body.querySelectorAll("[data-c]")) x.checked = def.cols.includes(x.dataset.c); return false; } },
      { label: "Cancel" },
    ],
  });
}
function saveList(app, st, win, def, ext) {
  const rows = sortList(st.data(), st.sort);
  const cols = st.cols.map((id) => COL[id]);
  let text;
  if (ext === "csv") {
    const q = (s) => (/[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s));
    text = [cols.map((c2) => c2.label).join(","), ...rows.map((r) => cols.map((c2) => q(c2.fmt(r))).join(","))].join("\n");
  } else {
    const w = cols.map((c2) => Math.max(c2.label.length, ...rows.map((r) => String(c2.fmt(r)).length)) + 1);
    text = [st.title(), st.header(), "", cols.map((c2, i) => c2.label.padEnd(w[i])).join(" "), ...rows.map((r) => cols.map((c2, i) => String(c2.fmt(r)).padEnd(w[i])).join(" ")), "", `Total flights: ${rows.length}`].join("\n");
  }
  app.UI.download(fileName(app, win.data.apt, def.label.replace(/\W+/g, "_").toLowerCase(), ext), text, ext === "csv" ? "text/csv" : "text/plain");
}

/* ---------------------------------------------------------------- delay histograms */

function openHistogram(app, apt, mode, which, opts) {
  if (mode === "GDT") { app.UI.infoBox("Delay Histograms are not available in GDT Mode.", "FSM Information"); return null; }
  const H = HIST[which];
  const labels = histLabels(H.binMin, H.bins);
  const compute = () => {
    const rows = reportRows(app, apt, mode).filter((r) => r.kind === "arr" && !isCnx(r));
    const items = [];
    for (const r of rows) {
      let v;
      if (which === "program") {
        if (r.active || isLanded(r) || !(r.ctd || r.cta)) continue;
        v = programDelayMin(r) ?? r.progDelay;
      } else v = absoluteDelayMin(r) ?? (isLanded(r) ? null : r.absDelay);
      if (v == null) continue;
      items.push({ r, v, bin: histBin(v, H.binMin, H.bins) });
    }
    return { items, counts: histogram(items.map((x) => x.v), H.binMin, H.bins) };
  };
  const graphTitle = (st) => `${H.title} Histogram: ${bare(apt)} ${st.header().split("\u2003").slice(1, 3).join(" ")}`;
  return reportWindow(app, {
    key: "hist-" + which, apt, mode, w: which === "absolute" ? 820 : 640, h: 430, icon: "&#128202;", x: opts.x, y: opts.y,
    label: () => H.title, toolbar: "",
    menus: (st, win) => [
      fileMenu(app, win, [{ label: "Save As", act: () => saveSvgPng(win, H.file) }]),
      { label: "Histogram", items: () => [{ label: "Freeze Data", chk: st.frozen, act: () => st.freeze(win) }] },
      { label: "Help", items: [{ label: "Histogram", act: () => helpBox(app, "Histogram", HIST_HELP) }] },
    ],
    compute,
    render: (st, win, data) => {
      const W = Math.max(320, win.body.clientWidth - 2), Hh = Math.max(220, win.body.clientHeight - 24);
      const d = data || { counts: new Array(H.bins).fill(0), items: [] };
      win.body.innerHTML = `<div class="fill"><div class="grow" style="overflow:hidden">${histSvg({ counts: d.counts, labels, W, H: Hh, title: graphTitle(st), xTitle: H.x })}</div>
        <div class="foot">Total flights: ${d.items.length}${which === "program" ? "\u2003(controlled, not active, not cancelled)" : "\u2003(not cancelled)"}\u2003<span class="note">Double-click a bar for the Flight List</span></div></div>`;
      const svg = win.body.querySelector("svg");
      svg.addEventListener("mousemove", (e) => {
        const b = e.target.closest("[data-bin]");
        if (!b) { app.tip(null); return; }
        const i = +b.dataset.bin;
        app.tip(`${labels[i]} min: ${d.counts[i]} flight${d.counts[i] === 1 ? "" : "s"}`, e);
      });
      svg.addEventListener("mouseleave", () => app.tip(null));
      svg.addEventListener("dblclick", (e) => {
        const b = e.target.closest("[data-bin]");
        if (!b) return;
        const i = +b.dataset.bin;
        app.tip(null);
        openFlightList(app, apt, mode, {
          key: `hist-${which}-${i}`, label: `${H.title} ${labels[i]}`, help: "Histogram",
          cols: ["acid", "major", "orig", "dest", "etd", "eta", "ctd", "cta", "beta", "igta", which === "program" ? "progDelay" : "absDelay"],
          rows: () => (st.data()?.items || []).filter((x) => x.bin === i).map((x) => ({ ...x.r, progDelay: which === "program" ? x.v : x.r.progDelay, absDelay: which === "absolute" ? x.v : x.r.absDelay })),
          text: `Flights in the ${labels[i]} minute bin of the ${H.title} histogram.`,
        });
      });
    },
  });
}
function saveSvgPng(win, name) {
  const svg = win.body.querySelector("svg");
  if (!svg) return;
  const xml = new XMLSerializer().serializeToString(svg);
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement("canvas");
    cv.width = svg.width.baseVal.value; cv.height = svg.height.baseVal.value;
    cv.getContext("2d").drawImage(img, 0, 0);
    cv.toBlob((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); });
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
}
const HIST_HELP = `DELAY HISTOGRAMS (FSM User's Guide, Chapter 21)

Program Delay   the delay controlled flights received from a TMI: max(0, CTA - BETA). Counts
                controlled flights that are not active and not cancelled. Bins 0-14 ... 150+.
Absolute Delay  total delay of each flight, ATC and airline: max(0, ETA - (IGTA - taxi)), taxi
                ${TAXI_MIN} minutes. Counts all flights that are not cancelled. Bins 0-14 ... 360+.

Point at a bar to see its count; double-click a bar for a Flight List of its flights.
Histogram > Freeze Data stops the graph updating with each ADL. Not available in GDT Mode.`;

/** A plain Flight List window of given rows (histogram drill-down, Query Manager results). */
function openFlightList(app, apt, mode, o) {
  return openListReport(app, apt || "ALL", mode, o.key, { label: o.label, help: o.help || "Flight List", cols: o.cols, rows: (a, b, c2, st) => o.rows(st), text: o.text || "", sort: o.sort, kind: o.kind }, { w: o.w || 820, h: o.h || 420 });
}

/* ---------------------------------------------------------------- slot lists */

/** Slot list rows of a data set: the actual GDP's slots (LIVE) or the modeled program's (GDT). */
function slotRows(app, apt, mode) {
  const rows = reportRows(app, apt, mode).filter((r) => r.kind === "arr");
  const typeOf = (ctl) => ({ UDP: "GDP", DAS: "DAS", GAAP: "GAAP", RSLOT: "GAAP", KEPT: "GDP", GS: "GS", EXEMPT: "GDP", COMP: "COMP" })[ctl] || ctl || "GDP";
  const mk = (r, o) => ({ acid: r.cs, cs: r.cs, dep: r.orig, arr: r.dest, igtd: r.igtd, erta: null, sh: false, user: r.user, carrier: r.carrier, depCenter: r.depCenter, ...o });
  if (mode === "GDT") {
    const v = app.gdtView(apt);
    if (!v) return { none: `${bare(apt)} has no modeled program: run Model in GDT Setup first.` };
    return { rows: assignAslots(v.model.flights.map((m) => mk(m, { ctd: m.exempt ? m.etd ?? app.D.wheelsUp?.get(m.cs) ?? m.igtd ?? null : m.edct, cta: m.cta, type: typeOf(m.control), ex: !!m.exempt, cx: false }))) };
  }
  const g = app.programs(apt).find((p) => p.kind === "gdp" && !p.proposed);
  if (!g) return { none: `${bare(apt)} has no actual GDP: no slot list.` };
  const adv = g.adv || {};
  const start = +(adv.gdt?.start || g.start), end = +(adv.gdt?.end || g.end);
  const edcts = adv.edcts || {};
  const out = [];
  for (const r of rows) {
    const e = edcts[r.cs] != null ? +edcts[r.cs] : null;
    const ctd = r.ctd ?? e;
    const t = ctd ? r.ctaDep ?? r.cta ?? (ok(r.eta) && ok(r.etd) && e ? r.eta + (e - r.etd) : r.eta) : r.eta;
    if (!ok(t) || t < start || t >= end) continue;
    if (isCnx(r) && !ctd) continue;
    out.push(mk(r, { ctd: ctd ?? r.etd ?? r.artd ?? r.pgtd ?? r.igtd, cta: t, type: ctd ? (r.ctlType && r.ctlType !== "GS" ? r.ctlType : "GDP") : "GDP", ex: !ctd, cx: isCnx(r), dla: adv.dla?.[r.cs] }));
  }
  return { rows: assignAslots(out) };
}

function openSlotList(app, apt, mode, by, opts = {}) {
  const centers = by === "center" ? opts.centers || repOpts(app).slotCenters || [...COUNT_CENTERS] : null;
  const compute = () => {
    const s = slotRows(app, apt, mode);
    if (s.none) return { text: `       ${by === "center" ? "B6" : "B8"} LIST REPORT\n\n     ${s.none}` };
    if (by === "carrier") return { text: slotListText(slotGroups(s.rows, slotCarrier), { title: "B8 LIST REPORT", label: "AIRLINE" }), n: s.rows.length };
    const inc = s.rows.filter((r) => centers.includes(centerKey(r.depCenter)));
    return { text: slotListText(slotGroups(inc, (r) => centerKey(r.depCenter), [...COUNT_CENTERS, "ZZZ"]), { title: "B6 LIST REPORT", label: "DEP CNTR" }), n: inc.length };
  };
  const label = by === "center" ? "Slot List By Center" : "Slot List By Carrier";
  return reportWindow(app, {
    key: "slot-" + by, apt, mode, w: 640, h: 500, icon: "&#128196;", x: opts.x, y: opts.y,
    label: () => label,
    toolbar: app.UI.toolBtn("save", app.UI.ICON.save, "Save As") + app.UI.toolBtn("print", app.UI.ICON.print, "Print"),
    tools: (st, win, t) => { if (t === "save") app.UI.download(fileName(app, apt, by === "center" ? "b6_list" : "b8_list", "txt"), st.data().text); else doPrint(app, win); },
    menus: (st, win) => [
      fileMenu(app, win, [{ label: "Save As", act: () => app.UI.download(fileName(app, apt, by === "center" ? "b6_list" : "b8_list", "txt"), st.data().text) }]),
      { label: "View", items: () => [{ label: "Freeze Data", chk: st.frozen, act: () => st.freeze(win) }, ...(by === "center" ? [{ label: "Select Included Centers...", act: () => slotCenterDialog(app, apt, mode, { win }) }] : [])] },
      { label: "Slot List", items: () => [{ label: "Search", act: async () => {
        const q = await app.UI.inputBox("Search for:", st.search || "", "Search");
        if (q == null) return;
        st.search = q.trim().toUpperCase();
        win.render();
        win.body.querySelector("mark")?.scrollIntoView({ block: "center" });
        if (st.search && !win.body.querySelector("mark")) app.UI.infoBox(`"${st.search}" not found.`, "Search");
      } }] },
      { label: "Help", items: [{ label: "Slot List", act: () => helpBox(app, "Slot List", SLOT_HELP) }] },
    ],
    compute,
    render: (st, win, d) => {
      let html = esc(d?.text || "");
      if (st.search) html = html.split(esc(st.search)).join(`<mark>${esc(st.search)}</mark>`);
      win.body.innerHTML = `<div class="fill"><div class="grow"><pre class="rtxt">${html}</pre></div></div>`;
    },
  });
}
function slotCenterDialog(app, apt, mode, opts = {}) {
  const c = repOpts(app);
  const sel = new Set(c.slotCenters || COUNT_CENTERS);
  const grid = (list, cols) => `<div style="display:grid;grid-template-columns:repeat(${cols}, 1fr);gap:3px 10px">${list.map((x) => `<label><input type="checkbox" data-ctr="${x}"${sel.has(x) ? " checked" : ""}> ${x}</label>`).join("")}</div>`;
  app.UI.dialog({
    title: "Slot List By Center", w: 380,
    html: `<div class="hdrBig" style="font-size:15px">Select Included Centers</div>
      <fieldset class="jgrp"><legend>US Centers</legend>${grid(US_CENTERS, 5)}</fieldset>
      <fieldset class="jgrp"><legend>Canadian Centers</legend>${grid(CAN_CENTERS, 5)}</fieldset>`,
    buttons: [
      { label: "OK", def: true, act: (d) => {
        const on = [...d.body.querySelectorAll("[data-ctr]")].filter((x) => x.checked).map((x) => x.dataset.ctr);
        if (!on.length) return;
        c.slotCenters = on; app.save();
        if (opts.win) { opts.win.close(); }
        openSlotList(app, apt, mode, "center", { centers: on });
      } },
      { label: "Clear All", act: (d) => { for (const x of d.body.querySelectorAll("[data-ctr]")) x.checked = false; return false; } },
      { label: "Cancel" },
    ],
  });
  return null;
}
const SLOT_HELP = `SLOT LIST (FSM User's Guide, Chapter 21)

By Carrier (B8 LIST REPORT): the slots of the actual GDP grouped by carrier; .GA holds general
aviation and military flights. By Center (B6 LIST REPORT): grouped by departure center, for the
centers chosen in the Slot List By Center dialog.

ACID   callsign             ASLOT  arrival airport + slot time + letter (FLL.111750A)
DEP    origin               ARR    destination
CTD    controlled departure CTA    controlled arrival (the slot)
TYPE   control type         EX     exempt (Y): the flight keeps its own times
CX     cancelled            SH     slot hold (none on VATSIM)
ERTA   earliest arrival     IGTD   initial gate departure time

In GDT Mode the list shows the modeled program. Slot List > Search finds text in the list.`;

/* ---------------------------------------------------------------- carrier statistics */

function carrierRows(app, apt, mode, delayType) {
  const rows = reportRows(app, apt, mode).filter((r) => r.kind === "arr");
  const v = mode === "GDT" ? app.gdtView(apt) : null;
  let pop;
  if (v) pop = rows.filter((r) => r.gdt);
  else {
    const g = app.programs(apt).find((p) => p.kind === "gdp" && !p.proposed);
    if (g) {
      const s = +(g.adv?.gdt?.start || g.start), e = +(g.adv?.gdt?.end || g.end);
      pop = rows.filter((r) => { const t = r.ctd ? r.ctaDep ?? r.cta : r.eta; return ok(t) && t >= s && t < e && !(isLanded(r) && !r.ctd); });
    } else pop = rows.filter((r) => r.ctd || r.cta);
  }
  return pop.map((r) => ({
    group: carrierGroup(r), cdm: r.cdm || "Y", cnx: isCnx(r), exempt: v ? !!r.exempt : !r.ctd, scheduled: r.user === "C" || r.user === "F" || r.user === "T",
    delay: delayType === "ABS" ? absoluteDelayMin(r) ?? r.absDelay ?? 0 : programDelayMin(r) ?? r.progDelay ?? 0,
  }));
}
function openCarrierStats(app, apt, mode, opts = {}) {
  const c = repOpts(app);
  const st0 = { delayType: c.delayType || "Program" };
  const updTime = () => { const d = new Date(app.adl()); return `${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${String(d.getUTCFullYear()).slice(2)} ${hhmm(+d).replace(/(\d\d)(\d\d)/, "$1:$2")}Z`; };
  return reportWindow(app, {
    key: "carrierStats", apt, mode, w: 860, h: 440, icon: "&#128200;", st: st0, x: opts.x, y: opts.y,
    label: () => "Carrier Statistics",
    toolbar: app.UI.toolBtn("save", app.UI.ICON.save, "Save As") + app.UI.toolBtn("print", app.UI.ICON.print, "Print"),
    tools: (st, win, t) => { if (t === "save") saveCs(app, st, apt); else doPrint(app, win); },
    menus: (st, win) => [
      fileMenu(app, win, [{ label: "Save As", act: () => saveCs(app, st, apt) }]),
      { label: "View", items: () => [{ label: "Freeze Data", chk: st.frozen, act: () => { st.freeze(win); } }] },
      { label: "Help", items: [{ label: "Carrier Statistics", act: () => helpBox(app, "Carrier Statistics", CS_HELP) }] },
    ],
    compute: (st) => ({ stats: carrierStatistics(carrierRows(app, apt, mode, st.delayType)), upd: updTime(), type: st.delayType }),
    render: (st, win, d) => {
      const s = d && d.type === st.delayType ? d : { stats: carrierStatistics(carrierRows(app, apt, mode, st.delayType)), upd: updTime() };
      win.body.innerHTML = `<div class="fill"><div class="rcs-hdr"><span>Element: ${esc(bare(apt))}</span><span class="sp"></span><span>ADL Update Time: ${esc(s.upd)}</span><span class="sp"></span>
        <span>Delay Type: <label><input type="radio" name="csdt" value="Program"${st.delayType === "Program" ? " checked" : ""}> Program</label> <label><input type="radio" name="csdt" value="ABS"${st.delayType === "ABS" ? " checked" : ""}> ABS</label></span></div>
        <div class="grow" style="margin:0 6px 6px;border:1px solid var(--panel-dk)"><pre class="rtxt">${esc(carrierStatsText(s.stats))}</pre></div></div>`;
      for (const r of win.body.querySelectorAll('[name="csdt"]')) r.onchange = () => { st.delayType = r.value; c.delayType = r.value; app.save(); if (st.frozen) st.snap = { ...st.snap, type: null }; win.render(); };
    },
  });
}
function saveCs(app, st, apt) {
  const s = carrierStatistics(carrierRows(app, apt, st.win.data.mode, st.delayType));
  app.UI.download(fileName(app, apt, "carrier_stats", "txt"), `${st.title()}\nElement: ${bare(apt)}   Delay Type: ${st.delayType}\n\n${carrierStatsText(s)}\n`);
}
const CS_HELP = `CARRIER STATISTICS (FSM User's Guide, Chapter 21)

Delay statistics per carrier for the flights in the program (flights with a CTA). Without a program
the flights holding a CTD are counted. In GDT Mode the modeled program is used.

#Flights Affected  Total / Non_Exempt (controlled) / Exempt / CNX (cancelled)
On Time %          non-exempt flights with less than 15 minutes of delay
Delay              Total minutes / share of all delay (%) / average over the carrier's flights /
                   average over its affected (non-exempt) flights
Max / Min          largest and smallest delay of its controlled flights
%Delay / %Traffic  equity: 1 = fair share, > 1 more delay than its share of traffic, < 1 less
Delay Type         Program = max(0, CTA - BETA); ABS = max(0, ETA - (IGTA - taxi))

Other = carriers that are not airlines; GA\\M = general aviation and military. Scheduled rows are
airline, cargo and air taxi flights; Non-Sched the rest.`;

/* ================================================================ Query Manager */

function qStore(app) {
  const c = app.comp("query");
  if (!Array.isArray(c.user)) c.user = [];
  return c;
}
const kwCls = (t) => (t === "AND" ? "and" : t === "OR" ? "or" : "cons");
const clone = (n) => JSON.parse(JSON.stringify(n));
const filterSummary = (n) => (n.type === "CONSTRAINT" ? `${n.name} ${constraintText(n)}` : `${n.type} ${n.name}: ${(n.children || []).map((k) => (k.type === "CONSTRAINT" ? constraintText(k) : `${k.type} ${k.name}`)).join(n.type === "OR" ? " OR " : " AND ")}`);
/** Built In and User Defined filters as a submenu (Flight List View > Apply Filter). */
function filterMenu(app, pick) {
  const user = qStore(app).user;
  return [
    { label: "Built In Filters", sub: BUILT_IN.map((n) => ({ label: `${n.type} ${n.name}`, act: () => pick(n) })) },
    { label: "User Defined Filters", off: !user.length, sub: user.map((n) => ({ label: `${n.type} ${n.name}`, act: () => pick(n) })) },
  ];
}

function openQueryManager(app, apt, mode) {
  const UI = app.UI;
  const qs = { sel: null, open: new Set(["ALL", "B", "U"]), clip: null, name: null };
  const nodeAt = (path) => {
    if (!path || path === "ALL" || path === "B" || path === "U") return null;
    const [root, ...idx] = path.split("/");
    let arr = root === "B" ? BUILT_IN : qStore(app).user, node = null;
    for (const i of idx) { node = arr[+i]; if (!node) return null; arr = node.children || []; }
    return node;
  };
  const parentList = (path) => {
    const parts = path.split("/");
    if (parts.length === 2) return parts[0] === "U" ? qStore(app).user : null;
    const p = nodeAt(parts.slice(0, -1).join("/"));
    return p ? p.children : null;
  };
  const isUser = (path) => !!path && path.startsWith("U");
  const canAddTo = (path) => path === "U" || (isUser(path) && path !== "U" && nodeAt(path)?.type !== "CONSTRAINT");
  const persist = () => { app.save(); };
  const toolbar = UI.toolBtn("save", UI.ICON.save, "Save") + `<span class="jtbSep"></span>` + UI.toolBtn("cut", "&#9986;", "Cut") + UI.toolBtn("copy", "&#10697;", "Copy") + UI.toolBtn("paste", "&#128203;", "Paste") +
    `<span class="jtbSep"></span><button class="jbtn" data-tb="fl">Flight List</button><button class="jbtn" data-tb="cf">Create Filter</button>`;
  const act = {
    save: () => { persist(); UI.infoBox(`User Defined Filters saved (${qStore(app).user.length}).`, "Query Manager"); },
    cut: () => { if (!isUser(qs.sel) || qs.sel === "U") return; act.copy(); const l = parentList(qs.sel); l.splice(+qs.sel.split("/").pop(), 1); qs.sel = null; persist(); win.render(); },
    copy: () => { const n = nodeAt(qs.sel); if (n) { qs.clip = clone(n); win.render(); } },
    paste: () => {
      if (!qs.clip) return;
      const target = qs.sel && canAddTo(qs.sel) ? qs.sel : "U";
      const list2 = target === "U" ? qStore(app).user : nodeAt(target).children = nodeAt(target).children || [];
      const n = clone(qs.clip);
      if (target === "U") n.name = uniqueName(n.name, list2.map((x) => x.name));
      list2.push(n);
      qs.open.add(target);
      persist(); win.render();
    },
    fl: () => { const n = nodeAt(qs.sel); if (n) chooseDataSet(app, apt, mode, n); },
    cf: () => createFilter(app, null, (node) => { const u = qStore(app).user; node.name = uniqueName(node.name, u.map((x) => x.name)); u.push(node); qs.sel = "U/" + (u.length - 1); qs.open.add("U"); persist(); win.render(); }),
    add: () => {
      if (!canAddTo(qs.sel)) return;
      addFilterDialog(app, (node) => {
        const list2 = qs.sel === "U" ? qStore(app).user : (nodeAt(qs.sel).children = nodeAt(qs.sel).children || []);
        if (qs.sel === "U") node.name = uniqueName(node.name, list2.map((x) => x.name));
        list2.push(node); qs.open.add(qs.sel); persist(); win.render();
      });
    },
    edit: () => {
      const n = nodeAt(qs.sel);
      if (!isUser(qs.sel) || !n) return;
      if (n.type === "CONSTRAINT") editConstraint(app, n, (c2) => { Object.assign(n, c2); persist(); win.render(); });
      else if ((n.children || []).every((k) => k.type === "CONSTRAINT")) createFilter(app, n, (node) => { Object.assign(n, node); persist(); win.render(); });
      else renameNode(n);
    },
    del: () => { if (!isUser(qs.sel) || qs.sel === "U") return; const l = parentList(qs.sel); l.splice(+qs.sel.split("/").pop(), 1); qs.sel = null; persist(); win.render(); },
    rename: () => { const n = nodeAt(qs.sel); if (isUser(qs.sel) && n) renameNode(n); },
  };
  const renameNode = async (n) => { const v = await UI.inputBox("Filter name:", n.name, "Rename Filter"); if (v && v.trim()) { n.name = v.trim().replace(/\s+/g, "_"); persist(); win.render(); } };
  const win = UI.openWindow({
    id: "query", title: "Query Manager", icon: "&#128269;", w: 600, h: 470, x: 120, y: 140, data: { kind: "query", apt, mode }, static: true,
    menus: () => [
      { label: "File", items: () => [{ label: "Save", act: act.save }, "-", { label: "Close", act: () => win.close() }] },
      { label: "Edit", items: () => [
        { label: "Cut", off: !isUser(qs.sel) || qs.sel === "U", act: act.cut }, { label: "Copy", off: !nodeAt(qs.sel), act: act.copy },
        { label: "Paste", off: !qs.clip, act: act.paste }, "-", { label: "Create Filter", act: act.cf }, { label: "Rename Filter", off: !isUser(qs.sel) || qs.sel === "U", act: act.rename },
      ] },
      { label: "View", items: () => [
        { label: "Rename Window", act: async () => { const v = await UI.inputBox("Please enter a name for the window:", qs.name || "Query Manager", "Rename Window"); if (v) { qs.name = v; win.setTitle(v); } } },
        { label: "Flight List", off: !nodeAt(qs.sel), act: act.fl },
      ] },
      { label: "Help", items: [{ label: "Query Manager", act: () => helpBox(app, "Query Manager", QM_HELP) }] },
    ],
    toolbar,
    render: (w) => {
      const tree = w.body.querySelector(".tree");
      const sc = tree ? tree.scrollTop : 0;
      const row = (n, path, lv) => {
        const kids = n.type !== "CONSTRAINT" ? n.children || [] : [];
        const open = qs.open.has(path);
        let h = `<div class="tn${qs.sel === path ? " sel" : ""}" style="--lv:${lv}" data-p="${path}"><span class="tg" data-tog="${path}">${kids.length ? (open ? "&#9662;" : "&#9656;") : ""}</span>${kids.length || n.type !== "CONSTRAINT" ? "&#128193;" : "&#128196;"} <span class="kw ${kwCls(n.type)}">${n.type}</span>${esc(n.name)}${n.type === "CONSTRAINT" ? `<span class="ex">${esc(constraintText(n))}</span>` : ""}</div>`;
        if (open) kids.forEach((k, i) => { h += row(k, `${path}/${i}`, lv + 1); });
        return h;
      };
      const folder = (key, kw, label, lv, list2) => {
        const open = qs.open.has(key);
        let h = `<div class="tn${qs.sel === key ? " sel" : ""}" style="--lv:${lv}" data-p="${key}"><span class="tg" data-tog="${key}">${open ? "&#9662;" : "&#9656;"}</span>&#128193; <span class="kw">${kw}</span>${label}</div>`;
        if (open && list2) list2.forEach((n, i) => { h += row(n, `${key === "B" ? "B" : "U"}/${i}`, lv + 1); });
        return h;
      };
      const user = qStore(app).user;
      const html = folder("ALL", "ALL", "All Filters", 0, null) + (qs.open.has("ALL") ? folder("B", "BUILT_IN", "Built In Filters", 1, BUILT_IN) + folder("U", "USER", "User Defined Filters", 1, user) : "");
      const sel = nodeAt(qs.sel);
      w.body.innerHTML = `<div class="fill"><div class="tree qtree" style="flex:1;margin:3px">${html}</div>
        <div class="rhint">${sel ? esc(filterSummary(sel)) : "Select a filter, then Flight List. Add / Edit / Delete work on User Defined Filters."}</div>
        <div class="jdlgBtns"><button class="jbtn" data-b="add"${canAddTo(qs.sel) ? "" : " disabled"}>Add</button><button class="jbtn" data-b="edit"${isUser(qs.sel) && qs.sel !== "U" ? "" : " disabled"}>Edit</button><button class="jbtn" data-b="del"${isUser(qs.sel) && qs.sel !== "U" ? "" : " disabled"}>Delete</button></div></div>`;
      w.body.querySelector(".tree").scrollTop = sc;
      const t = w.toolbar;
      t.querySelector('[data-tb="fl"]').disabled = !sel;
      t.querySelector('[data-tb="cut"]').disabled = !isUser(qs.sel) || qs.sel === "U";
      t.querySelector('[data-tb="copy"]').disabled = !sel;
      t.querySelector('[data-tb="paste"]').disabled = !qs.clip;
    },
  });
  if (!win._qmBound) {
    win._qmBound = true;
    win.toolbar.addEventListener("click", (e) => { const b = e.target.closest("[data-tb]"); if (b && !b.disabled && act[b.dataset.tb]) act[b.dataset.tb](); });
    win.body.addEventListener("click", (e) => {
      const b = e.target.closest("[data-b]");
      if (b && !b.disabled) { act[b.dataset.b](); return; }
      const tg = e.target.closest("[data-tog]");
      if (tg) { const p = tg.dataset.tog; if (qs.open.has(p)) qs.open.delete(p); else qs.open.add(p); win.render(); return; }
      const n = e.target.closest("[data-p]");
      if (n) { qs.sel = n.dataset.p; win.render(); }
    });
    win.body.addEventListener("dblclick", (e) => {
      const n = e.target.closest("[data-p]");
      if (!n) return;
      const p = n.dataset.p, node = nodeAt(p);
      if (!node || node.type !== "CONSTRAINT") { if (qs.open.has(p)) qs.open.delete(p); else qs.open.add(p); win.render(); }
      else act.fl();
    });
  }
  return win;
}

function addFilterDialog(app, done) {
  app.UI.dialog({
    title: "Add Filter", w: 330,
    html: `<fieldset class="jgrp"><legend>Filter Type</legend>
        <label class="jrow"><input type="radio" name="aft" value="OR"> OR List</label>
        <label class="jrow"><input type="radio" name="aft" value="AND" checked> AND List</label>
        <label class="jrow"><input type="radio" name="aft" value="CONSTRAINT"> Constraint</label></fieldset>
      <label class="jrow">Filter name <input class="jin" id="afn" style="flex:1" value="New_Filter"></label>`,
    buttons: [
      { label: "OK", def: true, act: (d) => {
        const type = d.body.querySelector('[name="aft"]:checked').value;
        const name = d.body.querySelector("#afn").value.trim().replace(/\s+/g, "_");
        if (!name) { app.UI.infoBox("The filter name cannot be blank.", "FSM Error", "error"); return false; }
        if (type === "CONSTRAINT") editConstraint(app, { type, name, attr: "ACID", op: "EQUALS", value: "" }, (c) => done({ type, ...c }));
        else done({ type, name, children: [] });
      } },
      { label: "Cancel" },
    ],
  });
}

/** Edit Constraint window (Figures 22-9 … 22-14): Attributes, Operators and Pre-defined Values panes plus a User Value. */
function editConstraint(app, c0, done) {
  const st = { attr: c0.attr || "ACID", op: c0.op || "EQUALS", value: c0.value ?? "" };
  const predefined = (a) => {
    const A = qAttr(a);
    if (!A) return [];
    if (A.type === "bool") return ["TRUE", "FALSE"];
    if (A.values) return A.values;
    if (/^(DCENTR|ACENTR)$/.test(a)) return [...US_CENTERS, ...CAN_CENTERS];
    return [];
  };
  const opt = (v, sel) => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(v)}</option>`;
  const hint = (a) => ({ time: "ddhhmm or hhmm; BETWEEN: two times; WITHIN_NEXT_MIN: minutes", num: "a number; BETWEEN: two numbers", text: "IN / NOT_IN: a list separated by spaces or commas" })[qAttr(a)?.type] || "";
  const d = app.UI.dialog({
    title: "Edit Constraint", w: 620,
    html: `<label class="jrow">Filter name <input class="jin" id="ecn" style="flex:1" value="${esc(c0.name || "")}"></label>
      <div class="jrow" style="align-items:stretch">
        <div class="qpane"><b>Attributes</b><select size="10" id="eca">${Q_ATTRS.map((a) => opt(a.id, st.attr)).join("")}</select></div>
        <div class="qpane"><b>Operators</b><select size="10" id="eco"></select></div>
        <div class="qpane"><b>Pre-defined Values</b><select size="10" id="ecv"></select></div>
      </div>
      <label class="jrow">User Value <input class="jin" id="ecu" style="flex:1" value="${esc(st.value)}"></label>
      <div class="rhint" id="ech"></div>`,
    buttons: [
      { label: "OK", def: true, act: (dd) => {
        const name = dd.body.querySelector("#ecn").value.trim().replace(/\s+/g, "_") || st.attr;
        const op = dd.body.querySelector("#eco").value;
        const value = dd.body.querySelector("#ecu").value.trim();
        if (!op) { app.UI.infoBox("Select an operator.", "FSM Error", "error"); return false; }
        done({ type: "CONSTRAINT", name, attr: st.attr, op, value: qAttr(st.attr)?.type === "bool" ? (value.toUpperCase() === "FALSE" ? "FALSE" : "TRUE") : value });
      } },
      { label: "Cancel" },
    ],
  });
  const fill = () => {
    const ops = opsFor(st.attr);
    if (!ops.includes(st.op)) st.op = ops[0];
    d.body.querySelector("#eco").innerHTML = ops.map((o) => opt(o, st.op)).join("");
    d.body.querySelector("#ecv").innerHTML = predefined(st.attr).map((v) => opt(v, String(st.value).toUpperCase())).join("");
    d.body.querySelector("#ech").textContent = hint(st.attr);
  };
  fill();
  d.body.querySelector("#eca").onchange = (e) => { st.attr = e.target.value; const nm = d.body.querySelector("#ecn"); if (!nm.value || Q_ATTRS.some((a) => a.id === nm.value)) nm.value = st.attr; fill(); };
  d.body.querySelector("#eco").onchange = (e) => { st.op = e.target.value; };
  d.body.querySelector("#ecv").onchange = (e) => {
    const u = d.body.querySelector("#ecu");
    if (/IN$/.test(st.op) && u.value) { const l = u.value.split(/[\s,]+/).filter(Boolean); if (!l.includes(e.target.value)) l.push(e.target.value); u.value = l.join(" "); } else u.value = e.target.value;
    st.value = u.value;
  };
}

/** Create Filter (Section 22): a named AND / OR filter built from attribute / operator / value rows. */
function createFilter(app, node, done) {
  const rows = node ? (node.children || []).map((k) => ({ attr: k.attr, op: k.op, value: k.value ?? "" })) : [{ attr: "DEST", op: "EQUALS", value: "" }];
  const st = { name: node ? node.name : "New_Filter", type: node ? node.type : "AND", rows };
  const sel = (list2, v, cls) => `<select class="${cls}">${list2.map((x) => `<option${x === v ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
  const d = app.UI.dialog({
    title: "Create Filter", w: 640,
    html: `<label class="jrow">Filter Name <input class="jin" id="cfn" style="flex:1" value="${esc(st.name)}"></label>
      <div class="jrow">Match: <label><input type="radio" name="cft" value="AND"${st.type === "AND" ? " checked" : ""}> AND (all rows)</label> <label><input type="radio" name="cft" value="OR"${st.type === "OR" ? " checked" : ""}> OR (any row)</label></div>
      <fieldset class="jgrp"><legend>Constraints</legend><div class="qrows" id="cfr"></div><button class="jbtn sm" id="cfadd">Add Row</button></fieldset>
      <div class="rhint" id="cfm"></div>`,
    buttons: [
      { label: "Reset All", act: () => { st.rows = [{ attr: "DEST", op: "EQUALS", value: "" }]; st.name = "New_Filter"; d.body.querySelector("#cfn").value = st.name; draw(); return false; } },
      { label: node ? "OK" : "Create", def: true, act: (dd) => {
        read();
        const name = dd.body.querySelector("#cfn").value.trim().replace(/\s+/g, "_");
        if (!name) { app.UI.infoBox("The filter name cannot be blank.", "FSM Error", "error"); return false; }
        const type = dd.body.querySelector('[name="cft"]:checked').value;
        done({ type, name, children: st.rows.map((r) => ({ type: "CONSTRAINT", name: r.attr, attr: r.attr, op: r.op, value: r.value })) });
      } },
      { label: "Cancel" },
    ],
  });
  const read = () => {
    st.rows = [...d.body.querySelectorAll(".qrow")].map((el) => ({ attr: el.querySelector(".qa").value, op: el.querySelector(".qo").value, value: el.querySelector(".qv").value.trim() }));
  };
  const preview = () => {
    read();
    const type = d.body.querySelector('[name="cft"]:checked').value;
    const n = { type, name: "preview", children: st.rows.map((r) => ({ type: "CONSTRAINT", ...r })) };
    const recs = app.S.active ? reportRows(app, app.S.active.apt, app.S.active.mode) : feedRows(app);
    const now = app.adl();
    const hits = recs.filter((r) => evalFilter(n, r, now)).length;
    d.body.querySelector("#cfm").textContent = `Matches ${hits} of ${recs.length} flights in ${app.S.active ? `${bare(app.S.active.apt)} ${app.S.active.mode}` : "the VATSIM feed"}.`;
  };
  const draw = () => {
    d.body.querySelector("#cfr").innerHTML = st.rows.map((r, i) => {
      const A = qAttr(r.attr);
      const vals = A?.type === "bool" ? ["TRUE", "FALSE"] : A?.values || [];
      return `<div class="jrow qrow" data-i="${i}">${sel(Q_ATTRS.map((a) => a.id), r.attr, "qa")}${sel(opsFor(r.attr), r.op, "qo")}<input class="jin qv" style="flex:1" list="cfl${i}" value="${esc(r.value)}"><datalist id="cfl${i}">${vals.map((v) => `<option value="${esc(v)}">`).join("")}</datalist><button class="jbtn sm" data-del="${i}" title="Remove row">&#10005;</button></div>`;
    }).join("");
    preview();
  };
  d.body.addEventListener("change", (e) => {
    if (e.target.classList.contains("qa")) { read(); const i = +e.target.closest(".qrow").dataset.i; st.rows[i].op = opsFor(st.rows[i].attr)[0]; st.rows[i].value = qAttr(st.rows[i].attr)?.type === "bool" ? "TRUE" : ""; draw(); return; }
    preview();
  });
  d.body.addEventListener("input", (e) => { if (e.target.classList.contains("qv")) preview(); });
  d.body.addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) { read(); st.rows.splice(+del.dataset.del, 1); if (!st.rows.length) st.rows.push({ attr: "DEST", op: "EQUALS", value: "" }); draw(); }
    if (e.target.id === "cfadd") { read(); st.rows.push({ attr: "ACID", op: "STARTS_WITH", value: "" }); draw(); }
  });
  draw();
}

/** Set Data Set (Figure 3-27): run the filter on an open data set, or on every flight in the VATSIM feed. */
function chooseDataSet(app, apt, mode, node) {
  const sets = (app.S.shortcuts || []).map((s) => ({ apt: s.apt, mode: s.mode, label: app.title("", s.apt, s.mode).replace(/^: /, "") }));
  const all = [...sets, { apt: "ALL", mode: "LIVE", label: "ALL FLIGHTS (VATSIM feed)" }];
  const pre = all.findIndex((s) => s.apt === apt && s.mode === mode);
  app.UI.dialog({
    title: "Set Data Set", w: 320,
    html: `<select size="8" id="sds" style="width:100%;height:150px">${all.map((s, i) => `<option value="${i}"${i === (pre >= 0 ? pre : 0) ? " selected" : ""}>${esc(s.label)}</option>`).join("")}</select>`,
    buttons: [{ label: "OK", def: true, act: (d) => { const s = all[+d.body.querySelector("#sds").value]; if (s) queryResults(app, s.apt, s.mode, node); } }, { label: "Cancel" }],
    onOpen: (d) => { d.body.querySelector("#sds").ondblclick = () => d.el.querySelector(".jdlgBtns .def").click(); },
  });
}
function queryResults(app, apt, mode, node) {
  const n = clone(node);
  const all = apt === "ALL";
  return openFlightList(app, apt, mode, {
    key: `q-${n.name}`, label: `Flight List (${n.name})`, help: "Query Manager", kind: "query",
    cols: all ? ["acid", "major", "type", "orig", "dest", "dcentr", "acentr", "etd", "eta", "ctd", "status"] : ["acid", "major", "type", "orig", "dest", "dcentr", "etd", "eta", "ctd", "cta", "status", "delayStatus"],
    rows: () => { const now = app.adl(); return (all ? feedRows(app) : reportRows(app, apt, mode)).filter((r) => evalFilter(n, r, now)); },
    text: `Flights matching ${filterSummary(n)}${all ? " anywhere in the VATSIM feed" : ""}.`,
    sort: { id: "acid", dir: 1 }, w: 900,
  });
}
const QM_HELP = `QUERY MANAGER (FSM User's Guide, Section 3.4 and Chapter 22)

Query and filter flights to make a Flight List of the flights that match.

AND         (red) all of the filters inside must match
OR          (blue) any of the filters inside may match
CONSTRAINT  (green) attribute / operator / value, e.g. [DEST EQUALS KATL]

Built In Filters are read-only. User Defined Filters: select the USER folder (or a user AND/OR
filter) and click Add (OR List, AND List or Constraint), or click Create Filter to build a named
AND / OR filter from rows of attribute, operator and value. Copy and Paste put a copy of any filter
(built in too) into the User Defined Filters. Edit changes a user filter; Delete removes it.
File > Save keeps the User Defined Filters in this browser.

Select a filter and click Flight List (or double-click a constraint): choose an open data set, or
ALL FLIGHTS to search every flight in the VATSIM feed. The list updates with each ADL; double-click
a flight for Flight Info. Flight lists can also apply these filters (View > Apply Filter).

Times are ddhhmm or hhmm (UTC); delays and ETE are minutes.`;

/* exports for tests of the record helpers that need no page */
export const _internal = { MEM, remember, enrich, feedRecord, reportRows, LISTS, COMPLIANCE, COL };
