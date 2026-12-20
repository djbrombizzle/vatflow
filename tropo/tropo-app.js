/**
 * Tropo virtual airline: site template (views, routing, demo state).
 *
 * Signed out, the page is the landing page and the sign-in page only. A signed-in
 * pilot's career (bids, purchases, flights) is saved to their account on the hub,
 * with a copy in this browser (localStorage "tropo.state.v2"). Flights are
 * filed by TropoCARS only.
 */
import {
  distNm, bearing, arcPoint, arcPoints, fmtMoney, fmtDuration, timeAgo, blockMinutes, flightPay, airfare, generateItinerary, parseAirports, simbriefLink, buildChallenges, weekStart, filterAirlines, airlineSale, AIRLINE_SALE_TAX, rankOf, trackStats,
  pilotStats, filterFlights, paginate, groupPairs, sortRows, equipType, liveImports, airlineValue, sharePrice, hubPrice, hoursFor, priceSeries, niceTicks, parseMetar, flightBonuses, starterAirline, starterRatings, airlineCategory, expandLegs,
  payRate, typeMinutes, dayTotals, dueDays, incomeTax, TAX_BRACKETS, utcDay, PAY_STEP, PAY_STEP_HOURS, BONUS_AFTER, BONUS_PER_FLIGHT, FLIGHT_BONUS,
} from "./tropo-core.js";
import {
  PAY_GROUPS, ACHIEVEMENTS, EQUIP, GRANTS, OLD_RATINGS, RATINGS as RATING_DATA, PROFILE_ITEMS, MAX_BADGES, FLOW_UPS, FLOW_HOURS, FLOW_DISCOUNT,
} from "./tropo-data.js";
import * as Auth from "./tropo-auth.js";

// "v2" since the launch reset (Dec 2026): careers kept in a browser from the test period are left behind.
const LS = "tropo.state.v2";
const GROUP = Object.fromEntries(PAY_GROUPS.map(g => [g.id, g]));
const GROUP_OF = Object.fromEntries(PAY_GROUPS.flatMap(g => g.types.map(t => [t, g])));   // aircraft type -> its pay group
// Type ratings are taken one by one; each sits in the pay group of its aircraft, and its training bond is that group's rating price.
const RATINGS = RATING_DATA.map(r => ({ ...r, group: GROUP_OF[r.types[0]], price: GROUP_OF[r.types[0]].rating }));
const RATING = Object.fromEntries(RATINGS.map(r => [r.id, r]));
const RATING_OF = Object.fromEntries(RATINGS.flatMap(r => r.types.map(t => [t, r])));   // aircraft type -> its type rating

/* ---------- world data (tropo/data/, built by scripts/build-tropo-data.mjs) ---------- */

let AIRPORTS = {}, AIRCRAFT = {}, AIRLINES = [], AL = {}, DATA_AS_OF = "", BUILT_AT = "";
const getJson = async url => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};
async function loadWorld() {
  const [airlines, airports, aircraft] = await Promise.all(["airlines", "airports", "aircraft"].map(n => getJson(`data/${n}.json`)));
  AIRPORTS = Object.fromEntries(Object.entries(airports).map(([icao, [name, city, country, lat, lon]]) => [icao, { icao, name, city, country, lat, lon }]));
  AIRCRAFT = Object.fromEntries(Object.entries(aircraft).map(([type, [name, cat, kt, range]]) => [type, { type, name, cat, kt, range }]));
  AIRLINES = airlines.airlines.map(a => {
    const groups = [...new Set(a.types.map(t => GROUP_OF[t]).filter(Boolean))], ids = groups.map(g => g.id);
    const category = airlineCategory(a, AIRCRAFT), value = airlineValue(a, GROUP_OF);
    // starter: a new pilot may take it as the free first airline, with one of starterRatings as the free rating
    const free = new Set(starterRatings(ids));
    return { ...a, category, value, starter: starterAirline(category, ids),
      starterRatings: [...new Set(a.types.map(t => RATING_OF[t]).filter(r => r && free.has(r.group.id)))].map(r => r.id) };
  });
  AL = Object.fromEntries(AIRLINES.map(a => [a.code, a]));
  DATA_AS_OF = airlines.asOf;
  BUILT_AT = airlines.builtAt || airlines.asOf;
}
// An airline's flights load the first time a page needs them. undefined: not asked, null: loading.
const legsCache = {};
function legsOf(code) {
  if (legsCache[code] === undefined) {
    legsCache[code] = null;
    getJson(`data/routes/${code}.json`).then(r => expandLegs(code, r, AIRPORTS), () => [])
      .then(legs => { legsCache[code] = legs; render(); });
  }
  return legsCache[code];
}

/* Flights pilots imported (a FlightAware link the hub checked against FlightStats). They are on every
   pilot's schedule for that airline until the schedule data is next rebuilt. */
let IMPORTS = [];
/** A hub import as a schedule row, with the real aircraft; null if Tropo lacks its airline, airports or aircraft. */
function importRow(i) {
  const a = AL[i.airline], dep = AIRPORTS[i.dep], arr = AIRPORTS[i.arr];
  const type = a && equipType(i.equip, EQUIP, a.types, t => !!AIRCRAFT[t] && !!GROUP_OF[t]);
  if (!a || !dep || !arr || !type) return null;
  return { id: `imp-${i.id}`, flight: i.flight, airline: i.airline, dep: i.dep, arr: i.arr, distNm: Math.round(distNm(dep, arr)), imp: true, type, date: i.date, depTime: i.depTime, by: i.by };
}
async function loadImports() {
  const r = await Auth.api("GET", "schedule/imports");
  if (!r.ok || !Array.isArray(r.imports)) return;
  IMPORTS = liveImports(r.imports, BUILT_AT).map(importRow).filter(Boolean);
  if (st) render();
}
// The same flight on the same route. Published flights can carry a letter suffix (SKW619R); imports never do.
const sameFlight = (a, b) => a.dep === b.dep && a.arr === b.arr && a.flight.replace(/\D+$/, "") === b.flight.replace(/\D+$/, "");
/** Imported flights of an airline that are not already on its schedule. */
const importsOf = (code, legs) => IMPORTS.filter(i => i.airline === code && !legs.some(l => sameFlight(l, i)));
const zulu = iso => (iso ? `${iso.slice(8, 10)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+iso.slice(5, 7) - 1]} ${iso.slice(11, 13)}${iso.slice(14, 16)}Z` : "");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel, el = document) => el.querySelector(sel);

/* ---------- state ---------- */

/** Minutes the pilot has flown on each aircraft group: their pay on a group rises with it. The same at every airline. */
const career = (flights = st.flights) => typeMinutes(flights, t => GROUP_OF[t]?.id);
const groupRate = (g, c = career()) => payRate(g.start, c[g.id] || 0);
const rateFor = (type, c = career()) => (GROUP_OF[type] ? groupRate(GROUP_OF[type], c) : 0);
function payFor(type, minutes, c = career()) { return flightPay(minutes, rateFor(type, c)); }

// A career starts empty: the pilot picks a free first airline and rating (view.start).
const newState = () => ({ v: 2, balance: 0, location: null, owned: {}, ratings: [], bids: [], flights: [], tx: [], bonusThrough: utcDay(Date.now() - 86400000) });
const started = () => Object.keys(st.owned).length > 0;
/** A saved career (from this browser or the pilot's account) made safe to use, or a new one if it cannot be. */
function cleanState(s) {
  try {
    if (s && s.v === 2 && (s.location === null || AIRPORTS[s.location])) {
      // Airlines, hubs and ratings that are no longer in the data are dropped.
      s.ratings = [...new Set(s.ratings.flatMap(id => OLD_RATINGS[id] || [id]))].filter(id => RATING[id]);
      // Sector bonuses are paid for days after this one; a career from before the bonus starts counting today.
      s.bonusThrough ||= utcDay(Date.now() - 86400000);
      for (const [code, o] of Object.entries(s.owned)) {
        if (!AL[code]) { delete s.owned[code]; continue; }
        o.hubs = o.hubs.filter(h => AL[code].hubs.includes(h));
        // One crew base per airline now, chosen freely: extra hubs bought earlier are refunded at the old price (5% of the airline).
        if (o.hubs.length > 1) {
          const back = hubPrice(AL[code].value) * (o.hubs.length - 1);
          s.balance = Math.round((s.balance + back) * 100) / 100;
          s.tx.unshift({ ts: Date.now(), desc: `Refund: ${o.hubs.length - 1} extra ${o.hubs.length === 2 ? "hub" : "hubs"} at ${AL[code].name} (hubs are free now)`, amt: back });
          o.hubs = o.hubs.slice(0, 1);
        }
        if (!o.hubs.length) o.hubs = AL[code].hubs.slice(0, 1);
      }
      s.bids = s.bids.filter(b => AIRPORTS[b.dep] && AIRPORTS[b.arr] && AIRCRAFT[b.type]);
      if (s.bond && !(s.owned[s.bond.airline] && RATING[s.bond.rating] && s.bond.left > 0)) delete s.bond;
      if (!Object.keys(s.owned).length) return newState();
      return s;
    }
  } catch { /* fall through to a new career */ }
  return newState();
}
function loadState() {
  try { return cleanState(JSON.parse(localStorage.getItem(LS))); } catch { return newState(); }
}
let st = null;
function saveLocal() { try { localStorage.setItem(LS, JSON.stringify(st)); } catch { /* private mode: state lasts for the visit */ } }

/* A signed-in pilot's career is saved to their account on the hub (/tropo/career), so it is the same in
   every browser. Signed out, it stays in this browser only. account.rev is the save count the hub last
   gave us; a save carries it, and the hub refuses a stale one (another browser saved in between). */
const account = { pilot: null, rev: 0, dirty: false, busy: false, timer: 0 };
function save() {
  saveLocal();
  if (account.pilot) { account.dirty = true; clearTimeout(account.timer); account.timer = setTimeout(pushCareer, 800); }
}
function takeCareer(career, rev) {
  account.rev = rev;
  account.dirty = false;
  st = cleanState(career);
  saveLocal();
  settleDays();
  payGrants();
  render();
}
/** Settles every day that has ended since the last settlement (days end at 0000Z): income tax off, sector bonus on. */
function settleDays() {
  const today = utcDay(Date.now()), due = dueDays(st.flights, st.bonusThrough, today);
  const yesterday = utcDay(Date.now() - 86400000);
  if (!due.length && st.bonusThrough === yesterday) return;
  for (const d of due) {
    if (d.tax) charge(-d.tax, `Income tax ${d.day}: on ${fmtMoney(d.pay)} flight pay`);
    if (d.bonus) charge(d.bonus, `Sector bonus ${d.day}: ${d.flights} flights, +${Math.round((d.flights - BONUS_AFTER) * BONUS_PER_FLIGHT * 100)}% of ${fmtMoney(d.pay)}`);
  }
  st.bonusThrough = yesterday;
  save();
  const tax = due.reduce((s, d) => s + d.tax, 0), bonus = due.reduce((s, d) => s + d.bonus, 0);
  if (due.length) toast(`Day settled: income tax ${fmtMoney(tax)}${bonus ? `, sector bonus ${fmtMoney(bonus)}` : ""}`);
}
/** Today's flights so far, with the tax and bonus they would settle at 0000Z, as a sentence. */
function todayLine() {
  const t = dayTotals(st.flights, utcDay(Date.now()));
  if (!t.flights) return `No flights yet today (UTC). More than ${BONUS_AFTER} flights in a day earns a sector bonus.`;
  const tax = `Income tax so far: <b class="neg">${fmtMoney(t.tax)}</b>, charged at 0000Z.`;
  return t.bonus
    ? `Today (UTC): ${t.flights} flights, ${fmtMoney(t.pay)} flight pay. ${tax} Sector bonus so far: +${Math.round((t.flights - BONUS_AFTER) * BONUS_PER_FLIGHT * 100)}% = <b class="pos">${fmtMoney(t.bonus)}</b>, paid at 0000Z.`
    : `Today (UTC): ${t.flights} ${t.flights === 1 ? "flight" : "flights"}, ${fmtMoney(t.pay)} flight pay. ${tax} ${BONUS_AFTER + 1 - t.flights} more for a sector bonus.`;
}
/** Pays any one-time credit (GRANTS) owed to the signed-in pilot: once per career, once it has a first airline. */
function payGrants() {
  const name = Auth.getPilot()?.name?.trim().toLowerCase();
  if (!account.pilot || !name || !started()) return;
  for (const g of GRANTS) {
    if (g.pilot.toLowerCase() !== name || (st.grants || []).includes(g.id)) continue;
    (st.grants ||= []).push(g.id);
    charge(g.amt, g.desc);
    save();
    toast(`${fmtMoney(g.amt)} added: ${g.desc}`);
  }
}
async function pushCareer() {
  clearTimeout(account.timer);
  if (!account.pilot || account.busy || !account.dirty) return;
  account.busy = true;
  account.dirty = false;
  const pilot = account.pilot, r = await Auth.api("POST", "career", { career: st, rev: account.rev });
  account.busy = false;
  if (account.pilot !== pilot) return;   // signed out or switched account meanwhile
  if (r.ok) account.rev = r.rev;
  else if (r.status === 409) { takeCareer(r.career, r.rev); toast("Your career was changed in another browser. The latest is loaded."); }
  else if (r.status === 400 && r.career) { takeCareer(r.career, r.rev); toast(r.error || "The server did not accept that change. Your saved career is loaded."); }   // a payout the hub refused
  else if (r.status !== 401 && r.status !== 400 && r.status !== 413) { account.dirty = true; account.timer = setTimeout(pushCareer, 15000); return; }   // server unreachable: try again
  if (account.dirty) pushCareer();
}
/** Follows the sign-in: loads the account's career, or gives it this browser's career if it has none yet. */
async function syncAccount() {
  const id = Auth.getPilot()?.id || null;
  if (!st || id === account.pilot) return;
  const was = account.pilot;
  account.pilot = id;
  account.dirty = false;
  clearTimeout(account.timer);
  if (!id) {
    // Signed out: the career stays with the account, and this browser starts clean.
    if (was) { st = newState(); ui.start = { page: 1 }; saveLocal(); render(); }
    return;
  }
  const r = await Auth.api("GET", "career");
  if (account.pilot !== id) return;
  if (!r.ok) { account.pilot = null; return; }   // not reachable: stay on this browser's copy, try again on the next page load
  if (r.career) takeCareer(r.career, r.rev);
  else { account.rev = r.rev; if (started()) { account.dirty = true; pushCareer(); } payGrants(); if (st) render(); }
  renderShell(location.hash.replace(/^#\/?/, "").split("/")[0] || "dashboard");
}
/** Waits until this browser's career is saved to the account; false if it could not be. */
async function flushCareer() {
  clearTimeout(account.timer);
  for (let i = 0; i < 100 && account.busy; i++) await new Promise(r => setTimeout(r, 100));
  if (account.dirty) await pushCareer();
  return !!account.pilot && !account.dirty && !account.busy;
}
/** Picks up changes made on the hub's side: a flight filed by TropoCARS, money from a friend. */
async function refreshCareer() {
  const id = account.pilot;
  if (!id || account.dirty || account.busy || document.visibilityState === "hidden") return;
  const r = await Auth.api("GET", "career");
  if (account.pilot !== id || account.dirty || account.busy || !r.ok || !r.career || r.rev === account.rev) return;
  const before = st;
  takeCareer(r.career, r.rev);
  const flown = st.flights.length - before.flights.length, got = st.tx.find(t => t.ts > (before.tx[0]?.ts || 0) && /^Received from /.test(t.desc));
  if (flown > 0) toast(`TropoCARS filed ${flown === 1 ? "a flight" : `${flown} flights`}. You are now at ${st.location}.`);
  else if (got) toast(`${got.desc}: ${fmtMoney(got.amt)}`);
}
setInterval(refreshCareer, 60000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") pushCareer(); else refreshCareer(); });

function charge(amt, desc) {
  st.balance = Math.round((st.balance + amt) * 100) / 100;
  st.tx.unshift({ ts: Date.now(), desc, amt });
}
const owns = code => !!st.owned[code];
const hasHub = (code, icao) => !!st.owned[code]?.hubs.includes(icao);   // owned[code].hubs holds the airline's one crew base
// Airfare is free for now. Set to false to charge airfare(nm) again.
const AIRFARE_FREE = true;
const fareTo = nm => (AIRFARE_FREE ? 0 : airfare(nm));
const rated = type => st.ratings.includes(RATING_OF[type]?.id);
const holds = g => st.ratings.some(id => RATING[id].group === g);   // any rating in this pay group
/** Aircraft of an airline the pilot may fly: the airline has it and the pilot holds its rating. */
const flyable = code => (AL[code]?.types || []).filter(rated);
const ratingsOf = a => RATINGS.filter(r => a.types.some(t => RATING_OF[t] === r));

/* ---------- training bond and flow-up ---------- */
const REG_TYPES = PAY_GROUPS[0].types;   // the regional pay group
/** The training bond as a card (dashboard, airline page), or "" when there is none. */
function bondCard() {
  const b = st.bond;
  if (!b) return "";
  const done = b.amt - b.left;
  return `<div class="card" style="margin-bottom:16px"><header>Training bond<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${esc(b.name)} at ${esc(AL[b.airline]?.name || b.airline)}</span></header><div class="body">
    <div class="row" style="font-size:13px"><span><b>${fmtMoney(done)}</b> of ${fmtMoney(b.amt)} flown back</span><span class="sp mono">${fmtMoney(b.left)} left</span></div>
    <div class="bar"><i style="width:${Math.min(100, (done / b.amt) * 100)}%"></i></div>
    <p class="hint">${esc(AL[b.airline]?.name || b.airline)} paid for this rating. Flight pay you earn there on the ${esc(b.name)} counts it down; your pay is not reduced. No airline trains you on another type until it is cleared.</p>
    <button class="btn sm" data-act="bond-pay" ${st.balance < b.left ? 'disabled title="Not enough balance"' : ""}>Pay off ${fmtMoney(b.left)}</button>
  </div></div>`;
}
/**
 * Flow-up at a regional airline: { hours, partners: [airline], claimed, free } or null when it has none.
 * free: it has one partner, given free at FLOW_HOURS; otherwise each partner sells at FLOW_DISCOUNT off.
 */
function flowOf(code) {
  const a = AL[code], partners = (FLOW_UPS[code] || []).map(c => AL[c]).filter(Boolean);
  if (!a || !partners.length || !a.types.some(t => REG_TYPES.includes(t))) return null;
  return { hours: hoursFor(st.flights, code, REG_TYPES), partners, claimed: st.flow?.[code] || null, free: (FLOW_UPS[code] || []).length === 1 };
}
/** The regional airline of the pilot's whose flow-up discount applies to buying airline `code`, or null. Each regional's discount is used once. */
function discountFrom(code) {
  return Object.keys(st.owned).find(c => { const f = flowOf(c); return f && !f.free && !f.claimed && f.hours >= FLOW_HOURS && f.partners.some(p => p.code === code); }) || null;
}
/** What the pilot pays for an airline: its value, less the flow-up discount when one applies. */
const airlineCost = a => (discountFrom(a.code) ? Math.round(a.value * (1 - FLOW_DISCOUNT)) : a.value);
/** Dashboard: progress toward each flow-up still open at the regional airlines the pilot owns. */
function flowLines() {
  const rows = Object.keys(st.owned).map(c => [c, flowOf(c)]).filter(([, f]) => f && !f.claimed && f.partners.some(p => !owns(p.code)));
  if (!rows.length) return "";
  return `<div class="card" style="margin-top:16px"><header>Flow-up</header><div class="body">${rows.map(([c, f]) => `
    <div class="row" style="font-size:13px"><span><a href="#/airline/${c}" style="color:var(--dawn)">${esc(AL[c].name)}</a> &rarr; ${f.partners.map(p => esc(p.name)).join(" or ")}</span>
      <span class="sp mono">${f.hours >= FLOW_HOURS ? (f.free ? "Ready: open the airline to claim" : `${Math.round(FLOW_DISCOUNT * 100)}% off unlocked`) : `${f.hours.toFixed(1)} / ${FLOW_HOURS} h`}</span></div>
    <div class="bar" style="margin-bottom:12px"><i style="width:${Math.min(100, (f.hours / FLOW_HOURS) * 100)}%"></i></div>`).join("")}
    <p class="hint">Fly ${FLOW_HOURS} hours on regional aircraft for a regional airline and its mainline partner is yours free, or ${Math.round(FLOW_DISCOUNT * 100)}% off one of its partners when it flies for several.</p></div></div>`;
}
/** The flow-up card for an airline page, or "". */
function flowCard(code) {
  const f = flowOf(code);
  if (!f) return "";
  const names = f.partners.map(p => esc(p.name)).join(f.free ? " or " : ", "), ready = f.hours >= FLOW_HOURS, mine = owns(code), pct = Math.round(FLOW_DISCOUNT * 100);
  const deal = f.free ? `${names} is yours free` : `one of the airlines it flies for (${names}) sells to you at ${pct}% off. You pick which, once`;
  const buttons = f.partners.map(p => owns(p.code) ? `<span class="tag teal">You own ${esc(p.name)}</span>`
    : f.free ? `<button class="btn sm pri" data-act="flow-claim" data-code="${code}" data-id="${p.code}">Flow up to ${esc(p.name)}</button>`
    : `<a class="btn sm pri" href="#/airline/${p.code}">${esc(p.name)} ${fmtMoney(airlineCost(p))}</a>`).join("");
  const body = f.claimed
    ? `<p class="hint" style="margin-top:0">${f.free ? "You flowed up from here to" : `You used this airline's ${pct}% discount on`} <a href="#/airline/${f.claimed}" style="color:var(--dawn)">${esc(AL[f.claimed]?.name || f.claimed)}</a>.</p>`
    : `<div class="row" style="font-size:13px"><span><b>${f.hours.toFixed(1)}</b> of ${FLOW_HOURS} hours on regional aircraft here</span></div>
       <div class="bar"><i style="width:${Math.min(100, (f.hours / FLOW_HOURS) * 100)}%"></i></div>
       <p class="hint">${mine ? "Fly" : "Own this airline and fly"} ${FLOW_HOURS} hours on its regional aircraft and ${deal}.</p>
       ${ready && mine ? `<span class="acts" style="flex-wrap:wrap">${buttons}</span>` : ""}`;
  return `<div class="card" style="margin-top:16px"><header>Flow-up<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${f.free ? "Free airline" : `${pct}% off`}</span></header><div class="body">${body}</div></div>`;
}


/* ---------- small HTML helpers ---------- */

const hue = code => [...code].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
/** An airline in words, for a tooltip: name, ICAO code and radio callsign. */
const alTitle = code => { const a = AL[code]; return a ? esc(`${a.name} · ICAO ${code}${a.callsign ? ` · Callsign "${a.callsign}"` : ""}`) : esc(code); };
const alBadge = (code, withName = false) =>
  `<span class="al" style="--h:${hue(code)}" title="${alTitle(code)}"><i>${esc(code)}</i>${withName ? `<span>${esc(AL[code]?.name || code)}</span>` : ""}</span>`;
const flightCell = f => `<span class="al" style="--h:${hue(f.airline)}" title="${alTitle(f.airline)}"><i>${esc(f.airline)}</i><span class="code">${esc(f.flight)}</span></span>`;
const acName = t => esc(AIRCRAFT[t]?.name || t);
const aptTitle = icao => esc(AIRPORTS[icao] ? `${AIRPORTS[icao].name}${AIRPORTS[icao].city ? `, ${AIRPORTS[icao].city}` : ""}` : icao);
const aptCity = icao => esc(AIRPORTS[icao]?.city || AIRPORTS[icao]?.name || "");
const apt = icao => `<span class="code" title="${aptTitle(icao)}">${esc(icao)}</span>`;

/** cols: [{ h, cls, cell(row) }] */
/**
 * cols: { h, cell, cls, sort }. With `sort` = { key, col, dir } (ui[key].sort holds the choice), a column
 * that has a `sort` id gets a header that sorts by it; the caller does the sorting.
 */
function table(cols, rows, { empty = "Nothing here yet.", rowCls, sort } = {}) {
  if (!rows.length) return `<div class="empty">${empty}</div>`;
  const head = c => {
    if (!sort || !c.sort) return `<th class="${c.cls || ""}">${c.h}</th>`;
    const on = sort.col === c.sort, dir = on ? (sort.dir < 0 ? "descending" : "ascending") : "none";
    return `<th class="${c.cls || ""}" aria-sort="${dir}"><button class="th-sort ${on ? "on" : ""}" data-act="sort" data-key="${sort.key}" data-col="${c.sort}" title="Sort by ${esc(c.h.toLowerCase())}">${c.h}<i>${on ? (sort.dir < 0 ? "&#9660;" : "&#9650;") : ""}</i></button></th>`;
  };
  return `<div class="tbl-scroll"><table class="tbl"><thead><tr>${cols.map(head).join("")}</tr></thead><tbody>` +
    rows.map(r => `<tr class="${rowCls ? rowCls(r) : ""}">${cols.map(c => `<td class="${c.cls || ""}">${c.cell(r)}</td>`).join("")}</tr>`).join("") +
    `</tbody></table></div>`;
}
function pager(p, key) {
  return `<div class="pager">Showing ${p.from} to ${p.to} of ${p.total}<span class="sp"></span>` +
    `<button class="btn sm" data-act="page" data-key="${key}" data-d="-1" ${p.page <= 1 ? "disabled" : ""}>Prev</button>` +
    `<span class="mono">${p.page} / ${p.pages}</span>` +
    `<button class="btn sm" data-act="page" data-key="${key}" data-d="1" ${p.page >= p.pages ? "disabled" : ""}>Next</button></div>`;
}
const options = (list, cur, all = "All") =>
  `<option value="">${all}</option>` + list.map(([v, label]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`).join("");
const page = (title, sub, body) => `<div class="wrap"><h1>${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ""}${body}</div>`;

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 3200);
}

/* ---------- maps ---------- */

let map = null, mapTimer = null;
function makeMap(id, center = [35, -60], zoom = 3) {
  if (typeof L === "undefined" || !$(`#${id}`)) return null;
  map = L.map(id, { worldCopyJump: true, minZoom: 2, zoomSnap: 0.5 }).setView(center, zoom);
  if (window.addVatflowBasemap) window.addVatflowBasemap(map);
  return map;
}
function dropMap() {
  clearInterval(mapTimer);
  mapTimer = null;
  if (map) { map.remove(); map = null; }
}
function drawRoutes(m, flights) {
  const seen = new Set(), pts = [];
  for (const f of flights) {
    const a = AIRPORTS[f.dep], b = AIRPORTS[f.arr];
    if (!a || !b) continue;
    const key = [f.dep, f.arr].sort().join();
    if (!seen.has(key)) {
      seen.add(key);
      L.polyline(arcPoints(a, b), { color: "#3ecfb2", weight: 1.4, opacity: 0.75 }).addTo(m);
    }
    for (const p of [a, b]) {
      if (seen.has(p.icao)) continue;
      seen.add(p.icao);
      pts.push([p.lat, p.lon]);
      L.circleMarker([p.lat, p.lon], { radius: 4, color: "#ffa24a", weight: 1, fillColor: "#ffa24a", fillOpacity: 0.9 })
        .bindTooltip(`${p.icao} ${p.name}`).addTo(m);
    }
  }
  if (pts.length > 1) m.fitBounds(pts, { padding: [30, 30], maxZoom: 6, animate: false });
}

/** Flights in progress, as TropoCARS reports them to the hub (pilot name, bid and position; no sign-in needed). */
const live = { flights: [] };
async function loadLive() {
  const r = await Auth.api("GET", "cars/live");
  if (r.ok && Array.isArray(r.flights)) live.flights = r.flights.filter(f => f && Number.isFinite(f.lat) && Number.isFinite(f.lon));
  for (const el of document.querySelectorAll(".count[data-live]")) { el.textContent = live.flights.length; el.hidden = !live.flights.length; }
  fillLanding();
}
const LIVE_PHASE = { Preflight: "Before take-off", Airborne: "In flight", Landed: "Landed" };
/** Share of the planned distance already covered, 0 to 1, or null when an airport is not known. */
function liveProgress(f) {
  const a = AIRPORTS[f.dep], b = AIRPORTS[f.arr];
  if (!a || !b) return null;
  const total = distNm(a, b);
  return total > 0 ? Math.max(0, Math.min(1, 1 - distNm(f, b) / total)) : null;
}
loadLive();
setInterval(() => { if (!document.hidden) loadLive(); }, 60000);

/* ---------- views ---------- */

const ui = { log: { status: [] }, sched: { here: true, page: 1 }, up: { cats: [], page: 1 }, fare: {}, buy: {}, stocks: { page: 1 }, stock: { range: "1M" }, lb: "hours" };
/** The hub that comes free with an airline: the one picked on its page, else its first. */
const freeHub = a => (a.hubs.includes(ui.buy[a.code]) ? ui.buy[a.code] : a.hubs[0]);
const view = {};

/* ---------- premium trips ---------- */

/* An aircraft a pilot left at an outstation (they flew it there from a hub, then took airfare out): the hub lists a
   trip back to that hub, at a multiple of the flight pay, for the other pilots who own the airline. */
const premium = { trips: [], mult: 2, at: 0 };
/** Loads the open trips when the list is over a minute old (or `force`), then redraws the dashboard. */
async function loadPremium(force) {
  if (!account.pilot || (!force && Date.now() - premium.at < 60000)) return;
  premium.at = Date.now();
  const r = await Auth.api("GET", "premium");
  if (!r.ok || !Array.isArray(r.trips)) return;
  premium.mult = r.mult > 1 ? r.mult : 2;
  premium.trips = r.trips.filter(t => t && AL[t.airline] && AIRPORTS[t.dep] && AIRPORTS[t.arr] && AIRCRAFT[t.type] && typeof t.id === "string");
  if (/^#\/dashboard/.test(location.hash)) render();
}
const premiumNm = t => Math.round(distNm(AIRPORTS[t.dep], AIRPORTS[t.arr]));
const premiumBid = id => st.bids.find(b => b.premium === id);
/** The dashboard card: premium trips of the airlines the pilot owns. Empty string when there are none. */
function premiumCard() {
  const trips = premium.trips.filter(t => owns(t.airline));
  if (!trips.length) return "";
  const c = career(), min = t => blockMinutes(premiumNm(t), AIRCRAFT[t.type].kt), pct = Math.round(premium.mult * 100);
  const action = t => {
    if (premiumBid(t.id)) return '<span class="tag teal">On your bids</span>';
    if (t.mine) return '<span class="tag" title="Another pilot has to bring it home">You left it there</span>';
    if (t.claim && !t.claim.mine) return `<span class="tag" title="Theirs until ${zulu(new Date(t.claim.until).toISOString())}">Taken by ${esc(t.claim.name)}</span>`;
    if (!rated(t.type)) return `<span class="tag bad" title="You need the rating for the ${acName(t.type)}">No ${esc(t.type)} rating</span>`;
    return `<button class="btn sm pri" data-act="premium-take" data-id="${esc(t.id)}">Take trip</button>`;
  };
  return `<div class="card premium" style="margin-top:16px"><header>Premium trips <span class="tag warn">${pct}% pay</span><span class="sp"></span><span class="muted opt" style="font-weight:400;font-size:12px">Aircraft left away from their hub</span></header>${table([
    { h: "Flight", cell: flightCell },
    { h: "From", cell: t => `${apt(t.dep)} <span class="muted city opt">${aptCity(t.dep)}</span>` + (t.dep === st.location ? ' <span class="tag warn" title="You are here">HERE</span>' : "") },
    { h: "Back to", cell: t => `${apt(t.arr)} <span class="muted city opt">${aptCity(t.arr)}</span>` },
    { h: "Aircraft", cell: t => `<span class="code" title="${acName(t.type)}">${esc(t.type)}</span>` },
    { h: "Block", cls: "r opt", cell: t => fmtDuration(min(t)) },
    { h: "Pay", cls: "r", cell: t => `<span class="mono pos" title="${pct}% of ${fmtMoney(payFor(t.type, min(t), c))}">${fmtMoney(payFor(t.type, min(t), c) * premium.mult)}</span>` },
    { h: "Left by", cls: "opt", cell: t => `${esc(t.by || "")} <span class="muted">${timeAgo(t.ts)}</span>` },
    { h: "", cls: "r", cell: action },
  ], trips)}<div class="body" style="padding-top:12px"><p class="hint" style="margin:0">A pilot flew these from a hub to an outstation and left without flying out. Fly one back to its hub with TropoCARS for ${pct}% of the flight pay. A trip is held for you for a day once you take it, and goes after a week.</p></div></div>`;
}
/** Takes a trip on the hub, then puts it on the bids. */
async function takePremium(id) {
  const t = premium.trips.find(x => x.id === id);
  if (!t || premiumBid(id) || !owns(t.airline) || !rated(t.type)) return;
  const r = await Auth.api("POST", "premium/claim", { id });
  if (!r.ok) { toast(r.error || "That trip could not be taken."); return loadPremium(true); }
  const nm = premiumNm(t);
  st.bids.push({ id: `prem-${id}`, premium: id, flight: t.flight, airline: t.airline, dep: t.dep, arr: t.arr, distNm: nm, type: t.type, minutes: blockMinutes(nm, AIRCRAFT[t.type].kt), uid: `b${Date.now()}`, airlineName: AL[t.airline]?.name, typeName: AIRCRAFT[t.type].name });
  save();
  toast(`Premium trip ${t.flight} ${t.dep}-${t.arr} added to your bids`);
  await loadPremium(true);
  render();
}
/** Gives back the trips of bids that are being removed. */
function releasePremium(bids) {
  const ids = bids.map(b => b.premium).filter(Boolean);
  if (!ids.length) return;
  Promise.all(ids.map(id => Auth.api("POST", "premium/release", { id }))).then(() => loadPremium(true));
}

view.dashboard = () => {
  const s = pilotStats(st.flights);
  const c = career();
  const stepMin = PAY_STEP_HOURS * 60;
  const payRows = PAY_GROUPS.filter(holds).map(g => `
    <div style="margin-top:12px"><div class="row" style="font-size:13px"><b>${esc(g.name)}</b>
      <span class="sp mono" style="white-space:nowrap">${fmtMoney(groupRate(g, c))}/h</span></div>
      <div class="bar" title="${(((c[g.id] || 0) % stepMin) / 60).toFixed(1)} of ${PAY_STEP_HOURS} hours to the next $${PAY_STEP} raise"><i style="width:${(((c[g.id] || 0) % stepMin) / stepMin) * 100}%"></i></div></div>`).join("");
  const recent = [...st.flights].sort((a, b) => b.ts - a.ts).slice(0, 5);
  const bids = table([
    { h: "Flight", cell: b => flightCell(b) + (b.premium ? ` <span class="tag warn" title="Premium trip: ${Math.round(premium.mult * 100)}% of the flight pay when you fly it to ${esc(b.arr)}">PREMIUM</span>` : "") },
    { h: "Leg", cls: "opt", cell: b => `Leg ${st.bids.indexOf(b) + 1} of ${st.bids.length}` },
    { h: "Dep", cell: b => apt(b.dep) + (b.dep === st.location ? ' <span class="tag warn" title="You are here">HERE</span>' : "") },
    { h: "Arr", cell: b => apt(b.arr) },
    { h: "Aircraft", cls: "wrap", cell: b => acName(b.type) },
    { h: "", cls: "r", cell: b => `<span class="acts">
        <a class="btn sm" href="${esc(simbriefLink(b))}" target="_blank" rel="noopener" title="Plan ${esc(b.flight)} ${b.dep} to ${b.arr} on SimBrief" aria-label="Plan ${esc(b.flight)} on SimBrief"><span class="long">SimBrief</span><span class="short">SB</span></a>
        <button class="btn sm danger" data-act="unbid" data-id="${b.uid}" title="Remove this bid" aria-label="Remove this bid"><span class="long">Remove</span><span class="short">&#x2715;</span></button></span>` },
  ], st.bids, { empty: 'No bids. Pick flights in <a href="#/schedules" style="color:var(--dawn)">Schedules</a> or build one in <a href="#/dispatcher" style="color:var(--dawn)">Dispatcher</a>.', rowCls: b => (b.dep === st.location ? "next" : "") });
  const flights = table([
    { h: "Flight", cell: flightLink }, { h: "Dep", cell: f => apt(f.dep) }, { h: "Arr", cell: f => apt(f.arr) },
    { h: "Aircraft", cell: f => acName(f.type) }, { h: "Date", cls: "r", cell: f => timeAgo(f.ts) },
  ], recent);
  const owned = Object.keys(st.owned).map(code => `
    <div class="card"><div class="body">
      <div class="row">${alBadge(code, true)}<span class="sp tag teal">${flyable(code).length} of ${AL[code].types.length} types rated</span></div>
      <div class="muted" style="margin-top:10px;font-size:12px">Crew base (click to go there)</div>
      <div class="hubs">${st.owned[code].hubs.map(h => h === st.location
        ? `<span class="hub here" title="You are here">${h}</span>`
        : `<button class="hub" data-act="jump" data-to="${h}" title="${aptTitle(h)}">${h}</button>`).join("")}</div>
    </div></div>`).join("");
  return page("Dashboard", "", `
    ${profileCard(pilotName(), profile(), `${rankOf(s.hours).name}${rankOf(s.hours).next ? ` &middot; ${rankOf(s.hours).left} h to ${rankOf(s.hours).next.name}` : ""} &middot; <a href="#/shop">Pilot Shop</a>`)}
    ${st.bond ? `<div style="margin-top:16px">${bondCard()}</div>` : ""}${flowLines()}
    <div class="stats" style="margin-top:16px">
      <div class="stat hl"><b>${fmtMoney(st.balance)}</b><span>Balance</span></div>
      <div class="stat"><b>${s.flights}</b><span>Flights</span></div>
      <div class="stat"><b>${s.hours}</b><span>Hours</span></div>
      <div class="stat"><b>${s.nm.toLocaleString("en-US")}</b><span>Nautical miles</span></div>
      <div class="stat"><b>${s.avgLanding ?? "-"}</b><span>Avg landing rate</span></div>
      <div class="stat"><b>${st.location}</b><span>Current airport</span></div>
    </div>
    ${eventCard()}${premiumCard()}
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>My Bids<span class="sp"></span>${st.bids.length ? '<button class="btn sm danger" data-act="unbid-all">Remove all</button>' : ""}</header>${bids}</div>
      <div class="card"><header>Recent Flights<span class="sp"></span><a class="btn sm ghost" href="#/logbook">Logbook</a></header>${flights}</div>
    </div>
    <div class="grid g3" style="margin-top:16px">
      <div class="card"><header>Pay<span class="sp"></span><a class="btn sm ghost" href="#/pay">Pay scale</a></header><div class="body" style="padding-top:4px">${payRows}<p class="hint" style="margin-top:14px">${todayLine()}</p></div></div>
      ${owned}</div>`);
};

view.dashboard.after = () => { loadPremium(); loadEvent(); };

view.logbook = () => {
  const f = ui.log;
  const rows = filterFlights([...st.flights].sort((a, b) => b.ts - a.ts), f);
  const airlines = [...new Set(st.flights.map(x => x.airline))].sort().map(c => [c, AL[c]?.name || c]);
  const types = [...new Set(st.flights.map(x => x.type))].sort().map(t => [t, AIRCRAFT[t]?.name || t]);
  return page("Logbook", "Every flight the tracker has filed for you. Click a flight for its path and what it paid.", `
    <div class="card"><div class="map" id="map"></div></div>
    <div class="split" style="margin-top:16px">
      <div class="card"><header>Filters<span class="sp"></span><button class="btn sm ghost" data-act="reset" data-key="log">Reset</button></header><div class="body">
        <label class="f">Airline</label><select data-f="log.airline">${options(airlines, f.airline)}</select>
        <label class="f">Departure</label><input type="text" data-f="log.dep" value="${esc(f.dep || "")}" placeholder="DFW, JFK">
        <label class="f">Arrival</label><input type="text" data-f="log.arr" value="${esc(f.arr || "")}" placeholder="DFW, JFK">
        <label class="f">Aircraft</label><select data-f="log.type">${options(types, f.type)}</select>
      </div></div>
      <div class="card">${table([
        { h: "Flight", cell: flightLink }, { h: "Dep", cell: x => apt(x.dep) }, { h: "Arr", cell: x => apt(x.arr) },
        { h: "Aircraft", cell: x => acName(x.type) }, { h: "Flight time", cls: "r", cell: x => fmtDuration(x.minutes) },
        { h: "Distance", cls: "r", cell: x => `${x.distNm} nm` }, { h: "Landing", cls: "r", cell: x => `${x.landingRate} fpm` },
        { h: "Pay", cls: "r", cell: x => `<span class="pos mono">${fmtMoney(x.pay)}</span>${flightExtras(x) > 0 ? `<div class="muted mono" style="font-size:11px" title="Bonuses, not taxed">+${fmtMoney(flightExtras(x))} bonus</div>` : ""}` },
        { h: "Flown", cls: "r", cell: x => timeAgo(x.ts) }, { h: "Status", cls: "r", cell: x => (x.divert ? `<span class="tag warn" title="Planned to ${esc(x.planned || "")}">Diverted</span>` : `<span class="tag ok">${x.status}</span>`) },
      ], rows, { empty: "No flights match these filters." })}</div>
    </div>`);
};
view.logbook.after = () => {
  const m = makeMap("map");
  if (m) drawRoutes(m, filterFlights(st.flights, ui.log));
};

const fitsRange = (type, nm) => nm <= (AIRCRAFT[type]?.range || 0);
const faLink = (dep, arr) => `https://www.flightaware.com/live/findflight?origin=${dep}&destination=${arr}`;

/** Schedules: paste a FlightAware link to add a real flight that is missing from the schedule. */
function importCard() {
  const found = ui.imp, v = found && importVerdict(found);
  const result = !found ? "" : `
    <div class="row" style="margin-top:12px;flex-wrap:wrap;gap:10px">${flightCell(found)}
      <span>${apt(found.dep)} <span class="muted city" title="${aptTitle(found.dep)}">${aptCity(found.dep)}</span> &rarr; ${apt(found.arr)} <span class="muted city" title="${aptTitle(found.arr)}">${aptCity(found.arr)}</span></span>
      <span class="muted">${esc(found.equipName || found.equip)} &middot; departs ${zulu(found.depTime)}</span>
      <span class="sp">${v.ok ? '<button class="btn sm pri" data-act="import-add">Add to schedule</button>' : ""}</span></div>
    ${v.ok ? "" : `<p class="form-msg" role="alert">${v.why}</p>`}`;
  return `<div class="card" style="margin-bottom:16px"><header>Import a flight<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Checked against FlightStats</span></header><div class="body">
    ${Auth.getPilot() ? `<form data-form="import" class="row" style="gap:10px">
        <input type="text" name="link" required placeholder="https://www.flightaware.com/live/flight/DAL1588" value="${esc(ui.impLink || "")}" style="flex:1;min-width:0">
        <button class="btn" type="submit">Check flight</button></form>
      <p class="hint">Flying a real flight that is not listed? Paste its FlightAware link. If it is a real flight of an airline you own, on an aircraft you are rated on, within 7 days of today, you can add it. It then shows for every pilot until the next schedule update.</p>
      ${formMsg("import")}${result}`
    : '<p class="hint" style="margin:0">Flying a real flight that is not listed? <a href="#/signin" style="color:var(--dawn)">Sign in</a> to add it from its FlightAware link.</p>'}
  </div></div>`;
}
/** Whether the pilot may add a flight the hub found: {ok} or {ok: false, why (HTML)}. */
function importVerdict(fl) {
  const a = AL[fl.airline];
  if (!a) return { ok: false, why: `Tropo does not have ${esc(fl.airline)} as an airline.` };
  if (!owns(fl.airline)) return { ok: false, why: `This is a ${esc(a.name)} flight, and you don't own ${esc(a.name)}. <a href="#/airline/${a.code}" style="color:var(--dawn)">See the airline</a>.` };
  if (!AIRPORTS[fl.dep] || !AIRPORTS[fl.arr]) return { ok: false, why: "One of its airports is not in Tropo's data." };
  const type = equipType(fl.equip, EQUIP, a.types, t => !!AIRCRAFT[t] && !!GROUP_OF[t]);
  if (!type) return { ok: false, why: `Tropo does not know its aircraft yet (${esc(fl.equipName || fl.equip || "not given")}).` };
  if (!rated(type)) return { ok: false, why: `It is flown by the ${acName(type)}: you need the ${esc(RATING_OF[type].name)} rating. <a href="#/assets" style="color:var(--dawn)">Type ratings</a>.` };
  // The hub says whether it is already listed (and checks again when the flight is submitted); the site's own copy is checked too.
  if (fl.listed || (legsCache[fl.airline] || []).some(l => sameFlight(l, fl)) || IMPORTS.some(i => sameFlight(i, fl))) {
    return { ok: false, why: `${esc(fl.flight)} ${fl.dep}-${fl.arr} is already on the schedule.` };
  }
  return { ok: true, type };
}

view.schedules = () => {
  const f = ui.sched, mine = Object.keys(st.owned);
  const head = "Real flights, listed under the airline that operates them. You see the airlines you own; pick an aircraft you are rated on, then bid.";
  if (!mine.length) return page("Schedules", head, `<div class="card"><div class="empty">You don't own an airline yet. Buy one in <a href="#/upgrades" style="color:var(--dawn)">Career Upgrades</a> to see its flights.</div></div>`);
  // "" is All: every airline you own, or every aircraft you are rated on.
  if (f.airline && !mine.includes(f.airline)) f.airline = "";
  const lines = f.airline ? [f.airline] : mine;
  const types = [...new Set(lines.flatMap(flyable))].sort();
  if (f.type && !types.includes(f.type)) f.type = "";
  const who = f.airline ? esc(AL[f.airline].name) : "Your airlines", what = f.type ? `the ${acName(f.type)}` : "your aircraft";
  const loaded = lines.map(c => [c, legsOf(c)]);
  // The aircraft the pilot can fly a flight on, best paid first.
  const fits = s => (f.type ? [f.type] : flyable(s.airline)).filter(t => flyable(s.airline).includes(t) && fitsRange(t, s.distNm))
    .sort((x, y) => rateFor(y) - rateFor(x) || AIRCRAFT[y].kt - AIRCRAFT[x].kt);
  let body;
  if (!types.length) body = `<div class="empty">You hold no type rating for an aircraft ${f.airline ? esc(AL[f.airline].name) + " flies" : "your airlines fly"}. Get one in <a href="#/upgrades" style="color:var(--dawn)">Career Upgrades</a>.</div>`;
  else if (loaded.some(([, l]) => !l)) body = '<div class="empty">Loading flights&hellip;</div>';
  else {
    // One row per airline and city pair: its flight numbers (and, with All aircraft, its aircraft) are chosen when
    // bidding. Imported flights come with their real aircraft, so each is its own row, as long as the pilot is rated on it.
    const want = { dep: f.dep, arr: f.arr };
    let rows = loaded.flatMap(([c, all]) => [
      ...filterFlights(importsOf(c, all), want).filter(s => rated(s.type) && (!f.type || s.type === f.type)).map(s => ({ ...s, key: s.id, flights: [s], types: [s.type] })),
      ...groupPairs(filterFlights(all, want)).map(s => ({ ...s, key: `${c}:${s.key}`, types: fits(s) })).filter(s => s.types.length)]);
    const typeOf = s => s.types[0];
    if (f.here) rows = rows.filter(s => s.dep === st.location);
    const c = career(), bidIds = new Set(st.bids.map(b => b.id + b.dep)), block = s => blockMinutes(s.distNm, AIRCRAFT[typeOf(s)].kt);
    const open = s => s.flights.filter(x => !bidIds.has(x.id + x.dep));   // flight numbers not bid yet
    const SORT = { flights: s => s.flights.length, dep: s => s.dep, arr: s => s.arr, dist: s => s.distNm, block, pay: s => payFor(typeOf(s), block(s), c) };
    const sort = SORT[f.sort?.col] ? f.sort : { col: "dep", dir: 1 };
    rows = sortRows(sortRows(sortRows(rows, s => s.arr), s => s.dep), SORT[sort.col], sort.dir);
    if (!f.sort) rows = sortRows(rows, s => (s.imp ? 0 : 1));   // unsorted: imported flights first
    const p = paginate(rows, f.page, 15);
    f.page = p.page;
    const bidCell = s => {
      const left = open(s);
      if (!left.length) return '<span class="tag teal">Bid</span>';
      const where = `data-airline="${s.airline}" data-dep="${s.dep}" data-arr="${s.arr}"`;
      if (s.flights.length === 1 && s.types.length === 1) return `<button class="btn sm pri" data-act="bid" data-id="${left[0].id}" data-type="${s.types[0]}" ${where}>Bid</button>`;
      if (f.pick !== s.key) return `<button class="btn sm pri" data-act="bid-pick" data-pair="${s.key}" title="Choose the flight number${s.types.length > 1 ? " and aircraft" : ""}">Bid</button>`;
      return `<select id="schedNum" aria-label="Flight number ${s.dep} to ${s.arr}">${left.map(x => `<option value="${x.id}">${esc(x.flight)}</option>`).join("")}</select>
        <select id="schedType" aria-label="Aircraft" ${s.types.length > 1 ? "" : "hidden"}>${s.types.map(t => `<option value="${t}">${acName(t)}</option>`).join("")}</select>
        <button class="btn sm pri" data-act="bid-num" ${where}>Bid</button><button class="btn sm ghost" data-act="bid-pick" data-pair="">Cancel</button>`;
    };
    body = table([
      { h: "Flights", sort: "flights", cell: s => s.imp
        ? flightCell(s) + ` <span class="tag teal" title="Imported${s.by ? ` by ${esc(s.by)}` : ""} from a real ${acName(s.type)} flight departing ${zulu(s.depTime)}. Stays until the next schedule update.">Imported &middot; ${esc(s.type)}</span>`
        : s.flights.length === 1 ? flightCell(s.flights[0])
        : `<span class="al" style="--h:${hue(s.airline)}" title="${s.flights.map(x => esc(x.flight)).join(", ")}"><i>${esc(s.airline)}</i><span>${s.flights.length} flights</span></span>` },
      { h: "Dep", sort: "dep", cell: s => `${apt(s.dep)} <span class="muted city opt" title="${aptTitle(s.dep)}">${aptCity(s.dep)}</span>` },
      { h: "Arr", sort: "arr", cell: s => `${apt(s.arr)} <span class="muted city" title="${aptTitle(s.arr)}">${aptCity(s.arr)}</span>` },
      { h: "Distance", sort: "dist", cls: "r", cell: s => `${s.distNm} nm` },
      ...(f.type ? [] : [{ h: "Aircraft", cell: s => `<span class="code" title="${s.types.map(acName).join(", ")}">${typeOf(s)}</span>${s.types.length > 1 ? ` <span class="muted">+${s.types.length - 1}</span>` : ""}` }]),
      { h: "Block", sort: "block", cls: "r", cell: s => fmtDuration(block(s)) },
      { h: "Pay", sort: "pay", cls: "r", cell: s => `<span class="mono">${fmtMoney(payFor(typeOf(s), block(s), c))}</span>` },
      { h: "", cls: "r wrap", cell: s => `<span class="acts">${f.pick === s.key ? "" : `<a class="btn sm ghost" href="#/brief/${s.airline}-${s.dep}-${s.arr}" title="Route, weather and aircraft for ${s.dep} to ${s.arr}">Details</a>`}${bidCell(s)}</span>` },
    ], p.rows, { sort: { key: "sched", ...sort }, empty: f.here && !f.dep
      ? `${who} ${f.airline ? "has" : "have"} no flights ${what} can fly from ${st.location}. Untick "Departing ${st.location}" to see the whole network, or reposition with <a href="#/airfare" style="color:var(--dawn)">Purchase Airfare</a>.`
      : "No flights match these filters." }) + pager(p, "sched");
  }
  return page("Schedules", head, `
    ${importCard()}
    <div class="split">
      <div class="card"><header>Filters<span class="sp"></span><button class="btn sm ghost" data-act="reset" data-key="sched">Reset</button></header><div class="body">
        <label class="f">Airline</label><select data-f="sched.airline"><option value="">All my airlines</option>${mine.map(c => `<option value="${c}" ${c === f.airline ? "selected" : ""}>${esc(AL[c].name)}</option>`).join("")}</select>
        <label class="f">Aircraft</label><select data-f="sched.type"><option value="">All my aircraft</option>${types.map(t => `<option value="${t}" ${t === f.type ? "selected" : ""}>${acName(t)}</option>`).join("")}</select>
        <p class="hint">${f.type ? `Your pay on this aircraft: ${fmtMoney(rateFor(f.type))} an hour.` : "Each route shows your best-paid aircraft for it. Choose the aircraft when you bid."}</p>
        <label class="f">Departure</label><input type="text" data-f="sched.dep" value="${esc(f.dep || "")}" placeholder="DFW, JFK">
        <label class="f">Arrival</label><input type="text" data-f="sched.arr" value="${esc(f.arr || "")}" placeholder="DFW, JFK">
        <div class="checks" style="margin-top:14px">
          <label><input type="checkbox" data-f="sched.here" ${f.here ? "checked" : ""}> Departing ${st.location}</label>
        </div>
        <p class="hint">One row per route: press Bid to choose its flight number. Click a column heading to sort. Flights have no set departure time: fly a bid whenever you like. Data as of ${esc(DATA_AS_OF)}.</p>
      </div></div>
      <div class="card">${body}</div>
    </div>`);
};

/* Other pilots (leaderboard, community): everyone who has started a career, from the hub. */
const others = { list: [], at: 0, failed: false };
/** Loads the pilot list when it is over a minute old, then redraws the page that asked. */
async function loadPilots() {
  if (Date.now() - others.at < 60000) return;
  others.at = Date.now();
  const r = await Auth.api("GET", "pilots");
  others.failed = !(r.ok && Array.isArray(r.pilots));
  if (!others.failed) others.list = r.pilots.filter(p => p && typeof p.name === "string" && Number.isFinite(p.hours) && Number.isFinite(p.flights));
  if (guest()) fillLanding(); else if (/^#\/(leaderboard|community)/.test(location.hash)) render();
}
const noPilots = () => (others.failed ? "The pilot list could not be loaded. Try again in a minute." : others.at ? "No pilots yet." : "Loading pilots...");

view.leaderboard = () => {
  const s = pilotStats(st.flights), myId = Auth.getPilot()?.id;
  const me = { id: "me", name: pilotName(), base: st.location, hours: s.hours, flights: s.flights, avgLanding: s.avgLanding, me: true };
  const key = ui.lb, val = r => r[key] ?? -Infinity;   // no landings yet sorts last
  const rows = [...others.list.filter(p => p.id !== myId), ...(started() ? [me] : [])].sort((a, b) => val(b) - val(a));
  const tab = (k, label) => `<button class="btn sm ${key === k ? "pri" : ""}" data-act="lb" data-k="${k}">${label}</button>`;
  return page("Leaderboard", "", `<div class="card"><header>Pilots<span class="sp"></span><span class="acts">${tab("hours", "Hours")}${tab("flights", "Flights")}${tab("avgLanding", "Landing rate")}</span></header>${table([
    { h: "#", cell: r => `<span class="mono">${rows.indexOf(r) + 1}</span>` },
    { h: "Pilot", cell: r => esc(r.name) + (r.me ? ' <span class="tag warn">YOU</span>' : "") },
    { h: "Rank", cell: r => rankTag(r.hours) },
    { h: "Base", cell: r => (r.base ? apt(r.base) : "-") },
    { h: "Flights", cls: "r", cell: r => r.flights }, { h: "Hours", cls: "r", cell: r => r.hours.toFixed(1) },
    { h: "Avg landing", cls: "r", cell: r => (Number.isFinite(r.avgLanding) ? `${r.avgLanding} fpm` : "-") },
  ], rows, { rowCls: r => (r.me ? "next" : ""), empty: noPilots() })}</div>`);
};
view.leaderboard.after = loadPilots;

view.community = () => page("Community", "Tropo pilots.", others.list.length ? `<div class="grid g4">${others.list.map(p => `
  <div class="card"><div class="body"><div class="row"><div class="badge-ico">${esc(p.name[0] || "?")}</div><div><b>${esc(p.name)}</b>${p.id === Auth.getPilot()?.id ? ' <span class="tag warn">YOU</span>' : ""}<div class="muted" style="font-size:12px">${rankOf(p.hours).name}</div></div></div>
  <dl class="kv" style="margin:14px 0 0"><dt>Base</dt><dd>${esc(p.base || "-")}</dd><dt>Hours</dt><dd>${p.hours.toFixed(1)}</dd><dt>Flights</dt><dd>${p.flights}</dd></dl></div></div>`).join("")}</div>`
  : `<div class="card"><div class="body muted">${noPilots()}</div></div>`);
view.community.after = loadPilots;

view.map = () => page("Live Map", "Pilots flying now with TropoCARS.", `<div class="card"><div class="map tall" id="map"></div></div>
  <div class="card" style="margin-top:16px"><header>In flight</header><div id="liveList"></div></div>`);
view.map.after = () => {
  const m = makeMap("map", [38, -40], 3);
  const layer = m ? L.layerGroup().addTo(m) : null;
  const draw = () => {
    const tf = live.flights;
    if (layer) {
      layer.clearLayers();
      for (const t of tf) {
        if (AIRPORTS[t.dep] && AIRPORTS[t.arr]) L.polyline(arcPoints(AIRPORTS[t.dep], AIRPORTS[t.arr]), { color: "#3ecfb2", weight: 1, opacity: 0.35, dashArray: "4 5" }).addTo(layer);
        L.marker([t.lat, t.lon], {
          icon: L.divIcon({ className: "plane", iconSize: [22, 22], html: `<svg viewBox="0 0 24 24" style="transform:rotate(${Math.round(t.hdg) || 0}deg)"><path d="M12 2c.8 0 1.4 1.2 1.4 2.6V9l7.6 4.6v2l-7.6-2.4v4.6l2.3 1.7V21L12 20l-3.7 1v-1.5l2.3-1.7v-4.6L3 15.600v-2L10.600 9V4.600C10.600 3.200 11.200 2 12 2z"/></svg>` }),
        }).bindTooltip(`${esc(t.flight)} ${esc(t.dep)}-${esc(t.arr)} · ${esc(t.pilot)}`).addTo(layer);
      }
    }
    const el = $("#liveList");
    if (el) el.innerHTML = table([
      { h: "Flight", cell: t => flightCell(t) }, { h: "Pilot", cell: t => esc(t.pilot) }, { h: "Dep", cell: t => apt(t.dep) },
      { h: "Arr", cell: t => apt(t.arr) }, { h: "Aircraft", cell: t => acName(t.type) },
      { h: "Altitude", cls: "r", cell: t => `${(Math.round(t.alt / 100) * 100).toLocaleString("en-US")} ft` }, { h: "Speed", cls: "r", cell: t => `${t.gs} kt` },
      { h: "Phase", cell: t => `<span class="tag teal">${LIVE_PHASE[t.phase] || "In flight"}</span>` },
      { h: "Progress", cls: "r", cell: t => { const f = liveProgress(t); return f == null ? "" : `${Math.round(f * 100)}%`; } },
    ], tf, { empty: "Nobody is flying right now. Start a flight in TropoCARS to appear here." });
  };
  draw();
  loadLive().then(draw);
  mapTimer = setInterval(() => loadLive().then(draw), 15000);
};

/** The pilot's challenges (buildChallenges in tropo-core.js): made from their own logbook, paid in hours of pay. */
function myChallenges() {
  const held = PAY_GROUPS.filter(holds), rate = Math.max(PAY_GROUPS[0].start, ...held.map(g => g.start));
  const owned = Object.keys(st.owned).filter(code => AL[code]).map(code => ({
    code, name: AL[code].name,
    rate: Math.max(PAY_GROUPS[0].start, ...AL[code].types.map(t => GROUP_OF[t]?.start || 0)),   // the airline's biggest aircraft
  }));
  return buildChallenges(st.flights, { now: Date.now(), rate, owned, airports: AIRPORTS, claims: st.claims || {} });
}
function challengeCard(c) {
  const num = n => n.toLocaleString("en-US") + (c.unit ? " " + c.unit : "");
  const state = c.claimed ? '<span class="sp tag">Paid</span>'
    : c.done ? `<button class="btn sm sp" data-act="claim" data-id="${esc(c.id)}">Claim ${fmtMoney(c.reward)}</button>`
    : '<span class="sp tag">In progress</span>';
  return `<div class="card ${c.claimed ? "off" : ""}"><div class="body"><div class="row"><b>${esc(c.title)}</b>
      <span class="sp price" title="${c.hours} ${c.hours === 1 ? "hour" : "hours"} of pay, not taxed">${fmtMoney(c.reward)}</span></div>
    <div class="muted" style="margin-top:4px">${esc(c.desc)}</div><div class="bar"><i style="width:${(c.n / c.goal) * 100}%"></i></div>
    <div class="row" style="margin-top:8px;font-size:12px;min-height:28px"><span class="mono">${num(c.n)} / ${num(c.goal)}</span>${state}</div></div></div>`;
}
view.challenges = () => {
  const list = myChallenges(), rank = c => (c.claimed ? 2 : c.done ? 0 : 1);
  const cards = group => sortRows(sortRows(list.filter(c => c.group === group), c => c.n / c.goal, -1), rank, 1).map(challengeCard).join("");
  const ends = weekStart(Date.now()) + 7 * 86400000, days = Math.max(1, Math.ceil((ends - Date.now()) / 86400000));
  const open = list.filter(c => c.done && !c.claimed).reduce((s, c) => s + c.reward, 0);
  return page("Challenges", `Made from your own logbook. ${open ? `<b class="price">${fmtMoney(open)}</b> ready to claim.` : "Rewards are paid when you claim them, and are not taxed."}`, `
    <h2 class="gen-h">This week <span class="muted" style="font-weight:400;font-size:13px">new challenges Monday 0000Z, in ${days} ${days === 1 ? "day" : "days"}</span></h2>
    <div class="grid g2">${cards("week")}</div>
    <h2 class="gen-h" style="margin-top:22px">Career</h2>
    <div class="grid g2">${cards("career")}</div>
    <p class="hint" style="margin-top:16px">A reward is a number of hours of pay: this week's and your personal ones at the starting rate of your best aircraft group, an airline's at the rate of its biggest aircraft. A weekly reward not claimed by Monday 0000Z is lost. Only flights filed by TropoCARS count.</p>`);
};

view.achievements = () => {
  const s = pilotStats(st.flights);
  return page("Achievements", "", `<div class="grid g4">${ACHIEVEMENTS.map(a => {
    const got = a.test(s, st);
    return `<div class="card ${got ? "" : "off"}"><div class="body row"><div class="badge-ico">${got ? "&#9733;" : "&#9734;"}</div><div><b>${esc(a.title)}</b><div class="muted" style="font-size:12px">${esc(a.desc)}</div></div></div></div>`;
  }).join("")}</div>`);
};

view.transactions = () => page("Transactions", `Balance <b class="price">${fmtMoney(st.balance)}</b>`, `<div class="card">${table([
  { h: "When", cell: t => timeAgo(t.ts) }, { h: "Description", cell: t => esc(t.desc) },
  { h: "Amount", cls: "r", cell: t => `<span class="mono ${t.amt < 0 ? "neg" : "pos"}">${t.amt < 0 ? "" : "+"}${fmtMoney(t.amt)}</span>` },
], st.tx)}</div>`);

/* ---------- start a career: one free airline and one free rating ---------- */

view.start = () => {
  const f = ui.start ||= { page: 1 }, a = AL[f.code];
  if (a?.starter) {
    const groups = a.starterRatings.map(id => RATING[id]);
    if (!a.starterRatings.includes(f.rating)) f.rating = groups[0].id;
    if (!a.hubs.includes(f.hub)) f.hub = a.hubs[0];
    return page("Start your career", `Step 2 of 2: your first type rating and home hub at ${esc(a.name)}. Both are free.`, `
      <div class="card narrow"><header>${alBadge(a.code, true)}<span class="sp"></span><button class="btn sm ghost" data-act="start-back">Pick another airline</button></header><div class="body">
        <label class="f">Type rating</label><select data-f="start.rating">${groups.map(g => `<option value="${g.id}" ${g.id === f.rating ? "selected" : ""}>${esc(g.name)} (${a.types.filter(t => RATING_OF[t] === g).join(", ")})</option>`).join("")}</select>
        <p class="hint">Starts at ${fmtMoney(RATING[f.rating].group.start)} an hour and rises $${PAY_STEP} for every ${PAY_STEP_HOURS} hours you fly in its pay group (${esc(RATING[f.rating].group.name)}). The rating is yours for good, at every airline you own later.</p>
        <label class="f">Home hub</label><select data-f="start.hub">${a.hubs.map(h => `<option value="${h}" ${h === f.hub ? "selected" : ""}>${h} ${aptCity(h)}</option>`).join("")}</select>
        <p class="hint">You start here with ${fmtMoney(0)}. More airlines you buy with flight pay; an airline you own trains you on its aircraft for free.</p>
        <button class="btn pri" data-act="start-go" style="margin-top:14px">Start career</button>
      </div></div>`);
  }
  const q = (f.name || "").trim().toLowerCase();
  const rows = AIRLINES.filter(x => x.starter && (!q || x.name.toLowerCase().includes(q) || x.code.toLowerCase() === q) && (!f.region || x.region === f.region) && (!f.cat || x.category === f.cat))
    .sort((x, y) => y.pairs - x.pairs || x.name.localeCompare(y.name));
  const p = paginate(rows, f.page, 10);
  f.page = p.page;
  return page("Start your career", "Step 1 of 2: pick your first airline. It is free. You can start at a regional airline, or at a small airline that flies the A320 or 737 and nothing bigger. Your dashboard, logbook, schedules and the other career pages open once you have picked.", `
    <div class="split">
      <div class="card"><header>Filters</header><div class="body">
        <label class="f">Airline name or code</label><input type="text" data-f="start.name" value="${esc(f.name || "")}">
        <label class="f">Region</label><select data-f="start.region">${options([...new Set(AIRLINES.filter(x => x.starter).map(x => x.region))].sort().map(r => [r, r]), f.region)}</select>
        <label class="f">Kind</label><select data-f="start.cat">${options([["Regional", "Regional airline"], ["Minor", "Small A320 / 737 airline"]], f.cat)}</select>
      </div></div>
      <div class="card">${table([
        { h: "Name", cell: x => alBadge(x.code, true) },
        { h: "Kind", cls: "wrap", cell: x => `<span class="tag">${x.category === "Regional" ? "Regional" : "Small"}</span>${(FLOW_UPS[x.code] || []).some(c => AL[c]) ? ` <span class="tag teal" title="Fly ${FLOW_HOURS} hours here and ${FLOW_UPS[x.code].length === 1 ? `${esc(AL[FLOW_UPS[x.code][0]].name)} is yours free` : `${FLOW_UPS[x.code].filter(c => AL[c]).map(c => esc(AL[c].name)).join(", ")} sells to you at ${Math.round(FLOW_DISCOUNT * 100)}% off (one of them, once)`}">${FLOW_UPS[x.code].length === 1 ? "Flows to" : `${Math.round(FLOW_DISCOUNT * 100)}% off`} ${FLOW_UPS[x.code].filter(c => AL[c]).join(", ")}</span>` : ""}` },
        { h: "Region", cell: x => x.region },
        { h: "Flies", cell: x => `<span style="white-space:normal">${x.starterRatings.map(id => esc(RATING[id].name)).join(", ")}</span>` },
        { h: "Routes", cls: "r", cell: x => x.pairs.toLocaleString("en-US") },
        { h: "", cls: "r", cell: x => `<button class="btn sm pri" data-act="start-pick" data-code="${x.code}">Choose</button>` },
      ], p.rows, { empty: "No starting airlines match these filters." })}${pager(p, "start")}</div>
    </div>`);
};

const CATS = ["Major", "Regional", "Minor", "Cargo"];
const UP_SORT = {
  name: a => a.name.toLowerCase(), category: a => a.category, region: a => a.region, hubs: a => a.hubs.length, types: a => a.types.length,
  routes: a => a.pairs, flights: a => a.legs, value: a => a.value,
};
view.upgrades = () => {
  const f = ui.up;
  const rows = filterAirlines(AIRLINES, f, { owns, cost: airlineCost, balance: st.balance, rated, groupOf: t => GROUP_OF[t]?.id, ratingOf: t => RATING_OF[t]?.id });
  // Sorted by the chosen column, names in order within it; unsorted, the most valuable first.
  const sort = f.sort || { col: "value", dir: -1 };
  const p = paginate(sortRows(sortRows(rows, a => a.name), UP_SORT[sort.col] || UP_SORT.value, sort.dir), f.page, 10);
  f.page = p.page;
  return page("Career Upgrades", `Browse ${AIRLINES.length} airlines worldwide to buy new airlines for your career. An airline you own trains you on its aircraft for free.`, `
    <div class="split">
      <div class="card"><header>Filters<span class="sp"></span><button class="btn sm ghost" data-act="reset" data-key="up">Reset</button></header><div class="body">
        <label class="f">Airline name or callsign</label><input type="text" data-f="up.name" value="${esc(f.name || "")}" placeholder="Delta, Speedbird">
        <label class="f">ICAO code</label><input type="text" data-f="up.code" value="${esc(f.code || "")}">
        <label class="f">Region</label><select data-f="up.region">${options([...new Set(AIRLINES.map(a => a.region))].sort().map(r => [r, r]), f.region)}</select>
        <label class="f">Aircraft family</label><select data-f="up.type">${options(RATINGS.filter(r => AIRLINES.some(a => a.types.some(t => RATING_OF[t] === r))).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })).map(r => [r.id, r.name]), f.type)}</select>
        <label class="f">Aircraft group</label><select data-f="up.group">${options(PAY_GROUPS.map(g => [g.id, g.name]), f.group)}</select>
        <label class="f">Hub airport</label><input type="text" data-f="up.hub" value="${esc(f.hub || "")}" placeholder="DFW">
        <label class="f">Categories</label><div class="checks">${CATS.map(c => `<label><input type="checkbox" data-cat="${c}" ${f.cats.includes(c) ? "checked" : ""}> ${c}</label>`).join("")}
</div>
        <label class="f">Max price ($)</label><input type="number" min="0" step="100" inputmode="numeric" data-f="up.maxPrice" value="${esc(f.maxPrice || "")}" placeholder="${Math.max(0, Math.floor(st.balance))}">
        <label class="f">Min routes</label><input type="number" min="0" step="10" inputmode="numeric" data-f="up.minRoutes" value="${esc(f.minRoutes || "")}" placeholder="Any">
        <div class="checks" style="margin-top:12px">
          <label title="Its price is within your balance of ${fmtMoney(st.balance)}"><input type="checkbox" data-f="up.afford" ${f.afford ? "checked" : ""}> I can afford it now</label>
          <label title="It flies at least one aircraft you hold a type rating for"><input type="checkbox" data-f="up.rated" ${f.rated ? "checked" : ""}> Flies an aircraft I am rated on</label>
          <label><input type="checkbox" data-f="up.hide" ${f.hide ? "checked" : ""}> Hide owned airlines</label></div>
      </div></div>
      <div class="card"><header>${rows.length.toLocaleString("en-US")} ${rows.length === 1 ? "airline" : "airlines"}${rows.length < AIRLINES.length ? ` <span class="muted" style="font-weight:400">of ${AIRLINES.length.toLocaleString("en-US")}</span>` : ""}</header>${table([
        { h: "Name", sort: "name", cell: a => `<a href="#/airline/${a.code}">${alBadge(a.code, true)}</a>${owns(a.code) ? ' <span class="tag teal">Owned</span>' : ""}` },
        { h: "Category", sort: "category", cell: a => `<span class="tag ${a.category === "Cargo" ? "warn" : ""}">${a.category}</span>` },
        { h: "Region", sort: "region", cell: a => a.region }, { h: "Hubs", sort: "hubs", cls: "r", cell: a => a.hubs.length }, { h: "Types", sort: "types", cls: "r", cell: a => a.types.length },
        { h: "Routes", sort: "routes", cls: "r", cell: a => a.pairs.toLocaleString("en-US") }, { h: "Flights", sort: "flights", cls: "r opt", cell: a => a.legs.toLocaleString("en-US") }, { h: "Value", sort: "value", cls: "r", cell: a => (airlineCost(a) < a.value ? `<span class="price" title="Flow-up discount; list price ${fmtMoney(a.value)}">${fmtMoney(airlineCost(a))}</span>` : `<span class="price">${fmtMoney(a.value)}</span>`) },
        { h: "", cls: "r", cell: a => `<a class="btn sm" href="#/airline/${a.code}">View</a>` },
      ], p.rows, { sort: { key: "up", ...sort }, empty: "No airlines match these filters." })}${pager(p, "up")}</div>
    </div>`);
};

/** Why the pilot cannot sell an airline of theirs right now, or "". */
/** The pilot was given this airline (first airline or a free flow-up). Older careers have no mark: their transactions say so. */
const gotFree = a => !!st.owned[a.code]?.free
  || st.tx.some(t => t.amt === 0 && (t.desc === `Airline ${a.name} (first airline, free)` || String(t.desc).startsWith(`Airline ${a.name} (flow-up from `)));
const sellBlock = a => (gotFree(a) ? "You were given this airline for free, so it cannot be sold"
  : Object.keys(st.owned).length < 2 ? "It is your only airline: a career needs one"
  : st.bond?.airline === a.code ? "Pay off the training bond you owe this airline first" : "");
function sellBtn(a) {
  const s = airlineSale(a.value, st.owned[a.code]?.paid), why = sellBlock(a);
  return `<button class="btn sm" data-act="sell-airline" data-code="${a.code}" ${why ? `disabled title="${esc(why)}"` : `title="Sells for ${fmtMoney(s.price)}, less ${Math.round(AIRLINE_SALE_TAX * 100)}% tax (${fmtMoney(s.tax)}): you get ${fmtMoney(s.net)}"`}>Sell airline</button>`;
}
view.airline = code => {
  const a = AL[code];
  if (!a) return page("Airline not found", "", '<a class="btn" href="#/upgrades">Back to Career Upgrades</a>');
  const mine = owns(code);
  const buyBtn = (act, id, price, label = "Buy") => `<button class="btn sm pri" data-act="${act}" data-code="${code}" data-id="${id}" ${st.balance < price ? `disabled title="Not enough balance"` : ""}>${label} ${fmtMoney(price)}</button>`;
  return page(`${alBadge(code)} ${esc(a.name)}`, `ICAO ${esc(code)}${a.callsign ? ` &middot; Callsign <b title="What controllers call this airline on the radio">${esc(a.callsign)}</b>` : ""} &middot; ${a.category} &middot; ${a.region} &middot; ${a.pairs.toLocaleString("en-US")} routes, ${a.legs.toLocaleString("en-US")} flights, longest ${a.longest.toLocaleString("en-US")} nm &middot; <a href="#/stock/${code}" style="color:var(--dawn)">Share price</a> &middot; <a href="#/upgrades" style="color:var(--dawn)">Back to Career Upgrades</a>`, `
    ${mine && st.bond?.airline === code ? bondCard() : ""}<div class="card"><div class="body row"><div><b>${mine ? "You own this airline" : "Buy this airline"}</b>
      <div class="muted" style="font-size:12px">${mine ? "Pick your crew base below; you can move it whenever you like. Type ratings are yours at every airline." : `You pick one crew base, and can move it whenever you like. Your type ratings come with you: you can fly ${flyable(code).length} of its ${a.types.length} aircraft types now.`}</div></div>
      <span class="sp">${mine ? `<span class="acts"><span class="tag teal">Owned</span>${sellBtn(a)}</span>` : `<span class="acts"><label class="muted" for="buyHub" style="font-size:12px">Crew base</label>
        <select id="buyHub" style="width:auto" data-f="buy.${code}">${a.hubs.map(h => `<option value="${h}" ${h === freeHub(a) ? "selected" : ""}>${h} ${aptCity(h)}</option>`).join("")}</select>${discountFrom(code) ? `<span class="tag teal" title="Flow-up discount from ${esc(AL[discountFrom(code)].name)}, good for one airline; full price ${fmtMoney(a.value)}">${Math.round(FLOW_DISCOUNT * 100)}% off</span>` : ""}${buyBtn("buy-airline", "", airlineCost(a), "Buy airline")}</span>`}</span></div></div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Crew base<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">One per airline, free to move</span></header>${table([
        { h: "Airport", cell: h => `${apt(h)} <span class="muted city" title="${aptTitle(h)}">${aptCity(h)}</span>` },
        { h: "", cls: "r", cell: h => hasHub(code, h) ? '<span class="tag teal">Your base</span>' : mine ? `<button class="btn sm" data-act="set-hub" data-code="${code}" data-id="${h}">Move here</button>` : h === freeHub(a) ? '<span class="tag teal">Chosen</span>' : "" },
      ], a.hubs)}</div>
      <div class="card"><header>Type ratings${a.fleetGuess ? '<span class="sp"></span><span class="tag warn" title="This airline\'s real fleet is not in the data yet, so it has one stand-in aircraft that can fly its longest flight.">Stand-in fleet</span>' : ""}</header>${table([
        { h: "Rating", cell: g => `<b>${esc(g.name)}</b><div class="muted" style="font-size:12px;white-space:normal">${a.types.filter(t => RATING_OF[t] === g).map(acName).join(", ")}</div>` },
        { h: "Your pay / h", cls: "r", cell: g => `<span class="mono" title="Pay group: ${esc(g.group.name)}">${fmtMoney(groupRate(g.group))}</span>` },
        { h: "Training bond", cls: "r", cell: g => `<span class="mono">${fmtMoney(g.price)}</span>` },
        { h: "", cls: "r", cell: g => st.ratings.includes(g.id) ? (st.bond?.rating === g.id ? '<span class="tag warn">Bond open</span>' : '<span class="tag teal">Rated</span>')
          : `<button class="btn sm pri" data-act="buy-rating" data-code="${code}" data-id="${g.id}" ${mine && !st.bond ? "" : `disabled title="${mine ? "Clear your open training bond first" : "Buy this airline first: it pays for your training"}"`}>Train free</button>` },
      ], ratingsOf(a))}<div class="body" style="padding-top:0"><p class="hint">A rating costs you nothing: the airline pays, and you fly its price back there on that type before any airline trains you again. One open bond at a time.</p></div></div>
    </div>${networkCard(code)}${crewCard(code)}${flowCard(code)}`);
};
/** The crew base the airline page is about: the pilot's own, or the one picked in the buy box. */
const baseOf = code => (owns(code) ? st.owned[code].hubs[0] : freeHub(AL[code]));
/** The airports an airline flies to from one airport, nearest first: [{arr, distNm, flights}]. Null while its flights load. */
function destsFrom(code, base) {
  const legs = legsOf(code);
  if (!legs) return null;
  const by = {};
  for (const l of legs) if (l.dep === base) (by[l.arr] ||= { arr: l.arr, distNm: l.distNm, flights: 0 }).flights++;
  return Object.values(by).sort((x, y) => x.distNm - y.distNm);
}
function networkCard(code) {
  const base = baseOf(code), dests = destsFrom(code, base);
  const count = !dests ? "Loading the flights..." : dests.length ? `${dests.length} ${dests.length === 1 ? "destination" : "destinations"}, ${dests.reduce((n, d) => n + d.flights, 0).toLocaleString("en-US")} flights, longest ${Math.round(dests[dests.length - 1].distNm).toLocaleString("en-US")} nm` : "No flights leave this airport";
  return `<div class="card" style="margin-top:16px"><header>Route network from ${base} <span class="muted city" style="font-weight:400" title="${aptTitle(base)}">${aptCity(base)}</span>
      <span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${count}</span></header>
    <div class="map" id="map" role="img" aria-label="Map of the routes ${esc(AL[code].name)} flies from ${base}"></div>
    ${dests?.length ? `<div class="body" style="padding-top:10px"><p class="hint" style="margin:0">${dests.slice(0, 40).map(d => `<a href="#/brief/${code}-${base}-${d.arr}" title="${aptTitle(d.arr)}, ${Math.round(d.distNm)} nm" style="color:inherit">${d.arr}</a>`).join(" &middot; ")}${dests.length > 40 ? ` and ${dests.length - 40} more` : ""}</p></div>` : ""}</div>`;
}
view.airline.after = code => {
  if (!AL[code]) return;
  loadCrew(code);
  const base = baseOf(code), B = AIRPORTS[base], dests = destsFrom(code, base);
  if (!B) return;
  const m = makeMap("map", [B.lat, B.lon], 5);
  if (!m) return;
  if (dests?.length) drawRoutes(m, dests.map(d => ({ dep: base, arr: d.arr })));
  // The crew base stands out from its destinations.
  L.circleMarker([B.lat, B.lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#ffa24a", fillOpacity: 1 }).bindTooltip(`${base} ${B.name} (crew base)`).addTo(m);
};

/* The custom leg: any two airports, for an airline and aircraft the pilot holds. */
function customLeg(mineAl) {
  const d = ui.disp ||= {};
  if (!mineAl.includes(d.airline)) d.airline = mineAl[0];
  const types = flyable(d.airline);
  if (!types.includes(d.type)) d.type = types[0];
  d.dep = (d.dep || st.location).trim().toUpperCase();
  d.arr = (d.arr || "").trim().toUpperCase();
  const A = AIRPORTS[d.dep], B = AIRPORTS[d.arr], ac = AIRCRAFT[d.type];
  const unknown = [d.dep, d.arr].filter(c => c && !AIRPORTS[c]);
  let plan = `<div class="empty">${unknown.length ? `${esc(unknown.join(", "))}: not an airport Tropo knows. Use the 4-letter ICAO code.` : "Enter a departure and an arrival (4-letter ICAO codes)."}</div>`;
  if (A && B && ac && d.dep !== d.arr) {
    const nm = distNm(A, B), minutes = blockMinutes(nm, ac.kt), far = nm > ac.range;
    plan = `<div class="body"><dl class="kv"><dt>Flight</dt><dd>${d.airline}9${String(Math.round(nm) % 1000).padStart(3, "0")}</dd><dt>From</dt><dd>${d.dep} ${aptTitle(d.dep)}</dd><dt>To</dt><dd>${d.arr} ${aptTitle(d.arr)}</dd><dt>Aircraft</dt><dd>${acName(d.type)}</dd>
      <dt>Distance</dt><dd>${Math.round(nm)} nm</dd><dt>Block time</dt><dd>${fmtDuration(minutes)}</dd><dt>Pay</dt><dd class="pos">${fmtMoney(payFor(d.type, minutes))}</dd></dl>
      <div style="margin-top:16px">${far ? `<span class="tag bad">Beyond the ${acName(d.type)}'s range (${ac.range} nm)</span>` : '<button class="btn pri" data-act="dispatch">Add to my bids</button>'}</div></div>`;
  }
  return `
    <div class="grid g2" style="align-items:start">
      <div class="card"><header>Flight</header><div class="body">
        <label class="f">Airline</label><select data-f="disp.airline">${mineAl.map(c => `<option value="${c}" ${c === d.airline ? "selected" : ""}>${esc(AL[c].name)}</option>`).join("")}</select>
        <label class="f">Aircraft</label><select data-f="disp.type">${types.map(t => `<option value="${t}" ${t === d.type ? "selected" : ""}>${acName(t)}</option>`).join("")}</select>
        <label class="f">Departure</label><input type="text" data-f="disp.dep" value="${esc(d.dep)}" maxlength="4" placeholder="KJFK">
        <label class="f">Arrival</label><input type="text" data-f="disp.arr" value="${esc(d.arr)}" maxlength="4" placeholder="EGLL">
      </div></div>
      <div class="card"><header>Plan</header>${plan}</div>
    </div>`;
}

/* ---------- dispatcher ---------- */

// Ticket codes (DFW -> KDFW) for "Conclude at"; loaded the first time the Dispatcher opens.
let IATA = null;
function iataCodes() {
  if (IATA === null) { IATA = {}; getJson("data/codes.json").then(c => { IATA = c.airports || {}; }, () => {}); }
  return IATA;
}
const GEN_TIMES = [30, 60, 90, 120, 180, 240, 360, 480, 600, 720];
const GEN_MAX_LEGS = 10;

/** The generator's settings, cleaned against what the pilot holds today. */
function genSettings() {
  const g = ui.gen ||= { legs: 1, start: "cur", airlines: [], types: [], newRoutes: false, bases: false, imports: true };
  const mine = Object.keys(st.owned);
  g.airlines = g.airlines.filter(c => mine.includes(c));
  const airlines = g.airlines.length ? g.airlines : mine;
  const fleet = [...new Set(airlines.flatMap(flyable))];
  g.types = g.types.filter(t => fleet.includes(t));
  if (g.start === "bids" && !st.bids.length) g.start = "cur";
  return { g, mine, airlines, fleet, types: g.types.length ? g.types : fleet };
}

/** Every flight the settings allow, each with the aircraft it would be flown on; null while schedules load. */
function genFlights() {
  const { g, airlines, types } = genSettings(), c = career();
  const min = +g.min || 0, max = +g.max || Infinity, taken = new Set(st.bids.map(b => b.id + b.dep));
  const fits = (t, nm) => { const m = blockMinutes(nm, AIRCRAFT[t].kt); return m >= min && m <= max; };
  const out = [];
  for (const code of airlines) {
    const legs = legsOf(code);
    if (!legs) return null;
    // The pilot's aircraft that reach the airport inside the time limits: the best-paid ones, one of them at random.
    const mineT = flyable(code).filter(t => types.includes(t)), byNm = new Map();
    for (const s of legs) {
      if (taken.has(s.id + s.dep)) continue;
      let best = byNm.get(s.distNm);
      if (!best) {
        const ok = mineT.filter(t => fitsRange(t, s.distNm) && fits(t, s.distNm)), top = Math.max(...ok.map(t => rateFor(t, c)));
        byNm.set(s.distNm, best = ok.filter(t => rateFor(t, c) === top));
      }
      if (best.length) out.push({ ...s, type: best[Math.floor(Math.random() * best.length)] });
    }
    if (g.imports) for (const s of IMPORTS) {
      if (s.airline === code && rated(s.type) && types.includes(s.type) && fits(s.type, s.distNm) && !taken.has(s.id + s.dep)) out.push(s);
    }
  }
  return out;
}

function genResult() {
  const r = ui.gen?.result;
  if (!r) return `<div class="empty">Set it up and press Generate itinerary. Nothing is added to your bids until you say so.</div>`;
  if (r.error) return `<div class="empty">${r.error}</div>`;
  const c = career(), min = l => blockMinutes(l.distNm, AIRCRAFT[l.type].kt);
  const total = r.legs.reduce((s, l) => s + min(l), 0), pay = r.legs.reduce((s, l) => s + payFor(l.type, min(l), c), 0);
  const last = r.legs[r.legs.length - 1];
  return table([
    { h: "#", cls: "opt", cell: l => r.legs.indexOf(l) + 1 },
    { h: "Flight", cell: flightCell },
    { h: "Dep", cell: l => `${apt(l.dep)} <span class="muted city opt">${aptCity(l.dep)}</span>` },
    { h: "Arr", cell: l => `${apt(l.arr)} <span class="muted city opt">${aptCity(l.arr)}</span>` },
    { h: "Aircraft", cell: l => `<span class="code" title="${acName(l.type)}">${esc(l.type)}</span>` },
    { h: "Block", cls: "r gen-x", cell: l => fmtDuration(min(l)) },
    { h: "Pay", cls: "r", cell: l => `<span class="mono pos">${fmtMoney(payFor(l.type, min(l), c))}</span>` },
  ], r.legs) + `<div class="body">
      <dl class="kv"><dt>Route</dt><dd class="code">${esc([r.legs[0].dep, ...r.legs.map(l => l.arr)].join(" \u2192 "))}</dd>
        <dt>Flying</dt><dd>${r.legs.length} ${r.legs.length === 1 ? "leg" : "legs"}, ${fmtDuration(total)}, ${r.legs.reduce((s, l) => s + l.distNm, 0).toLocaleString("en-US")} nm</dd>
        <dt>Flight pay</dt><dd class="pos">${fmtMoney(pay)} <span class="muted">before bonuses and tax</span></dd>
        <dt>Ends at</dt><dd>${esc(last.arr)} ${aptTitle(last.arr)}</dd></dl>
      ${r.legs[0].dep === st.location ? "" : `<p class="hint">It starts at ${esc(r.legs[0].dep)} and you are at ${esc(st.location || "no airport")}: get there first (<a href="#/airfare" style="color:var(--dawn)">Purchase Airfare</a>).</p>`}
      <div class="gen-go"><button class="btn pri" data-act="gen-add">Add ${r.legs.length === 1 ? "it" : `all ${r.legs.length}`} to my bids</button>
        <button class="btn ghost" data-act="gen">Generate again</button></div></div>`;
}

view.dispatcher = () => {
  const { g, mine, airlines, fleet } = genSettings();
  if (!mine.length) return page("Dispatcher", "", `<div class="card"><div class="empty">You need an airline first. Buy one in <a href="#/upgrades" style="color:var(--dawn)">Career Upgrades</a>.</div></div>`);
  iataCodes();
  const loading = airlines.some(c => !legsOf(c));
  const checks = (key, list, label) => `<div class="checks gen-multi">${list.map(v => `<label><input type="checkbox" data-multi="gen.${key}" value="${v}" ${g[key].includes(v) ? "checked" : ""}> ${label(v)}</label>`).join("")}</div>`;
  const time = (key, any) => `<select data-f="gen.${key}" id="gen-${key}"><option value="">${any}</option>${GEN_TIMES.map(m => `<option value="${m}" ${+g[key] === m ? "selected" : ""}>${fmtDuration(m)}</option>`).join("")}</select>`;
  const check = (key, title, hint) => `<label class="gen-opt"><input type="checkbox" data-f="gen.${key}" ${g[key] ? "checked" : ""}><span><b>${title}</b><small>${hint}</small></span></label>`;
  return page("Dispatcher", "Let Tropo put together a ready-to-fly itinerary from your airlines' real flights, or build a single leg of your own.", `
    <div class="grid g2 gen" style="align-items:start">
      <div class="card"><header>Generate an itinerary</header><div class="body">
        <label class="f" for="gen-start">Starting point</label>
        <select data-f="gen.start" id="gen-start">
          <option value="cur" ${g.start === "cur" ? "selected" : ""}>Current airport${st.location ? ` (${esc(st.location)})` : ""}</option>
          ${st.bids.length ? `<option value="bids" ${g.start === "bids" ? "selected" : ""}>Where my bids end (${esc(st.bids[st.bids.length - 1].arr)})</option>` : ""}
          <option value="base" ${g.start === "base" ? "selected" : ""}>Random crew base</option></select>
        <p class="hint">Random crew base picks one of your crew bases for the selected airlines each time you generate.</p>
        <label class="f" for="gen-legs">Number of legs</label>
        <input type="number" id="gen-legs" data-f="gen.legs" data-quiet min="1" max="${GEN_MAX_LEGS}" step="1" value="${esc(g.legs)}">
        <label class="f">Airlines</label>${checks("airlines", mine, c => `<span class="code">${esc(c)}</span> ${esc(AL[c].name)}`)}
        <p class="hint">Leave all unticked to use any airline you own.</p>
        <label class="f">Aircraft</label>${fleet.length ? checks("types", fleet, t => acName(t)) : '<p class="hint">You hold no rating for these airlines yet.</p>'}
        <p class="hint">Leave all unticked to use any type rating you hold.</p>
        <div class="gen-times"><div><label class="f" for="gen-min">Min flight time</label>${time("min", "Any")}</div>
          <div><label class="f" for="gen-max">Max flight time</label>${time("max", "Any")}</div></div>
        <label class="f" for="gen-end">Conclude at <span class="muted">(optional)</span></label>
        <input type="text" id="gen-end" data-f="gen.end" data-quiet value="${esc(g.end || "")}" placeholder="DFW, KJFK" autocomplete="off">
        <p class="hint">The last leg lands at one of these airports. Ticket codes (DFW) and ICAO codes (KDFW) both work.</p>
        ${check("newRoutes", "Prefer routes not yet flown", "City pairs missing from your logbook are picked more often.")}
        ${check("bases", "Prefer flights to/from my crew bases", "Legs that touch a crew base of the selected airlines are picked more often.")}
        ${check("imports", "Include imported flights", "Real flights pilots imported from FlightAware, on the aircraft that flew them.")}
        <div class="gen-go"><button class="btn pri" data-act="gen" ${loading ? "disabled" : ""}>${loading ? "Loading schedules\u2026" : "Generate itinerary"}</button></div>
      </div></div>
      <div class="card"><header>Itinerary</header>${genResult()}</div>
    </div>
    <h2 class="gen-h">Custom leg</h2>
    <p class="hint" style="margin:0 0 12px">Any two airports, for an airline and aircraft you hold. It goes on your bid list like a scheduled flight.</p>
    ${customLeg(mine)}`);
};

/* ---------- stock market ---------- */

// The hub's market: multipliers of the airlines that have moved, the rules, and the pilot's shares.
const market = { data: null, at: 0 };
async function loadMarket() {
  market.at = Date.now();
  const r = await Auth.api("GET", "stocks");
  if (r.ok) { market.data = r; if (location.hash.startsWith("#/stocks")) render(); }
}
const stockOf = code => market.data?.market[code] || { m: 1, d: 0, h: 0 };
const priceOf = code => sharePrice(AL[code].value, stockOf(code).m);
const pct = (v, digits = 1) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
/** Runs a hub call that changes the career: this browser's copy is saved first and the hub's answer loaded after. */
async function hubChange(route, body) {
  if (!(await flushCareer())) return { ok: false, error: "Your career could not be saved just now. Try again." };
  const r = await Auth.api("POST", route, { ...body, rev: account.rev });
  if (r.career) takeCareer(r.career, r.rev);
  return r;
}

view.stocks = () => {
  const head = "One share price per airline, the same for every pilot. Prices move once a day, at 0000Z, and only with flying: more hours flown for an airline this week than last pushes it up, fewer pulls it down.";
  const d = market.data;
  if (!d) return page("Stock Market", head, '<div class="card"><div class="empty">Loading the market&hellip;</div></div>');
  const f = ui.stocks, R = d.rules, mine = d.mine?.pos || {}, q = (f.q || "").trim().toLowerCase();
  const held = Object.entries(mine).filter(([c]) => AL[c]);
  const worth = held.reduce((s, [c, p]) => s + p.n * priceOf(c), 0), paid = held.reduce((s, [, p]) => s + p.cost, 0);
  let rows = AIRLINES.filter(a => (!q || a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q)) && (!f.mine || mine[a.code]) && (!f.flown || stockOf(a.code).h > 0));
  const SORT = { name: a => a.name, price: a => priceOf(a.code), day: a => stockOf(a.code).d, hours: a => stockOf(a.code).h, yours: a => mine[a.code]?.n || 0, value: a => (mine[a.code]?.n || 0) * priceOf(a.code) };
  const sort = SORT[f.sort?.col] ? f.sort : null;
  // Unsorted: your shares first, then the most flown, then the most expensive.
  rows = sort ? sortRows(sortRows(rows, a => a.name), SORT[sort.col], sort.dir)
    : rows.sort((a, b) => (mine[b.code]?.n || 0) - (mine[a.code]?.n || 0) || stockOf(b.code).h - stockOf(a.code).h || b.value - a.value || a.name.localeCompare(b.name));
  const p = paginate(rows, f.page, 12);
  f.page = p.page;
  const pick = AL[f.pick] ? f.pick : null, pos = pick && mine[pick], price = pick && priceOf(pick);
  const trade = !pick ? '<p class="hint" style="margin:0">Press Trade on an airline to buy or sell its shares.</p>' : `
    <div class="row" style="flex-wrap:wrap;gap:10px">${alBadge(pick, true)}<span class="mono">${fmtMoney(price)} a share</span>
      <span class="muted">You hold ${pos?.n || 0} of ${R.sharesMax}${pos ? `, bought for ${fmtMoney(pos.cost)}` : ""}</span></div>
    ${Auth.getPilot() ? `<form data-form="stock-trade" class="row" style="gap:10px;margin-top:12px;flex-wrap:wrap">
      <input type="hidden" name="airline" value="${pick}">
      <input type="number" name="shares" min="1" max="${R.sharesMax}" step="1" required placeholder="Shares" aria-label="Shares" style="width:110px">
      <button class="btn pri" type="submit" name="side" value="buy">Buy</button>
      <button class="btn" type="submit" name="side" value="sell" ${pos ? "" : "disabled"}>Sell</button></form>
    ${formMsg("stock-trade")}` : '<p class="hint"><a href="#/signin" style="color:var(--dawn)">Sign in</a> to trade.</p>'}`;
  return page("Stock Market", head, `
    <div class="stats">
      <div class="stat hl"><b>${fmtMoney(worth)}</b><span>Your shares</span></div>
      <div class="stat"><b class="${worth - paid < 0 ? "neg" : worth - paid > 0 ? "pos" : ""}">${fmtMoney(worth - paid)}</b><span>Gain since buying</span></div>
      <div class="stat"><b>${fmtMoney(d.mine?.div || 0)}</b><span>Dividends to collect</span></div>
      <div class="stat"><b>${fmtMoney(st.balance)}</b><span>Balance</span></div>
    </div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Trade<span class="sp"></span>${d.mine?.div > 0 ? '<button class="btn sm pri" data-act="stock-collect">Collect dividends</button>' : ""}</header><div class="body">${trade}</div></div>
      <div class="card"><header>How it works</header><div class="body">
        <p style="margin-top:0" class="hint">${stockHow(R)} Buying and selling never move a price.</p>
        <p class="hint" style="margin-bottom:0">Up to ${R.sharesMax} shares of one airline. Every trade has a ${R.fee * 100}% fee, and ${R.gainsTax * 100}% of the profit on a sale goes in tax. A share earns ${R.dividend * 100}% of its price on each day its airline is flown. Prices as of ${esc(d.day)} (UTC).</p></div></div>
    </div>
    <div class="card" style="margin-top:16px"><header>Airlines<span class="sp"></span>
      <span class="acts" style="align-items:center"><label class="muted" style="font-size:12px"><input type="checkbox" data-f="stocks.mine" ${f.mine ? "checked" : ""}> Mine</label>
      <label class="muted" style="font-size:12px"><input type="checkbox" data-f="stocks.flown" ${f.flown ? "checked" : ""}> Flown this week</label>
      <input type="search" data-f="stocks.q" value="${esc(f.q || "")}" placeholder="Airline or code" style="max-width:200px"></span></header>${table([
      { h: "Airline", sort: "name", cell: a => `<a href="#/stock/${a.code}" title="Price chart and figures">${alBadge(a.code, true)}</a>` },
      { h: "Price", sort: "price", cls: "r", cell: a => `<span class="mono">${fmtMoney(priceOf(a.code))}</span>` },
      { h: "Last day", sort: "day", cls: "r", cell: a => { const v = stockOf(a.code).d; return `<span class="mono ${v > 0 ? "pos" : v < 0 ? "neg" : "muted"}">${v ? pct(v) : "0.0%"}</span>`; } },
      { h: "Hours, 7 days", sort: "hours", cls: "r", cell: a => stockOf(a.code).h.toFixed(1) },
      { h: "Yours", sort: "yours", cls: "r", cell: a => mine[a.code]?.n || '<span class="muted">0</span>' },
      { h: "Value", sort: "value", cls: "r", cell: a => mine[a.code] ? `<span class="mono">${fmtMoney(mine[a.code].n * priceOf(a.code))}</span>` : "" },
      { h: "", cls: "r", cell: a => `<button class="btn sm ${pick === a.code ? "pri" : ""}" data-act="stock-pick" data-code="${a.code}">Trade</button>` },
    ], p.rows, { sort: { key: "stocks", ...(sort || { col: "", dir: 1 }) }, empty: "No airline matches." })}${pager(p, "stocks")}</div>`);
};
// Reloaded when the page opens, at most every 30 seconds (loading re-renders the page, which runs this again).
view.stocks.after = () => { if (Date.now() - market.at > 30000) loadMarket(); };

/* ---------- flight briefing (Schedules: Details) ---------- */

// METARs from VATSIM's weather service, kept 10 minutes: { ICAO: { at, raw } } ("" when there is none).
const wx = {};
async function loadWx(codes) {
  const need = codes.filter(c => /^[A-Z0-9]{4}$/.test(c) && !(wx[c] && Date.now() - wx[c].at < 600000));
  if (!need.length) return;
  for (const c of need) wx[c] = { at: Date.now(), raw: wx[c]?.raw ?? null, loading: true };
  let lines = [];
  try {
    const res = await fetch(`https://metar.vatsim.net/metar.php?id=${need.join(",")}`, { cache: "no-store" });
    if (res.ok) lines = (await res.text()).split("\n").map(l => l.trim()).filter(Boolean);
  } catch { /* shown as not available */ }
  for (const c of need) wx[c] = { at: Date.now(), raw: lines.find(l => l.startsWith(c + " ")) || "" };
  if (location.hash.startsWith("#/brief/")) render();
}
const WX_CAT = { VFR: ["ok", "Good visual conditions"], MVFR: ["teal", "Marginal visual conditions"], IFR: ["warn", "Instrument conditions"], LIFR: ["bad", "Low instrument conditions"] };
function wxCard(title, icao) {
  const w = wx[icao], m = w?.raw ? parseMetar(w.raw) : null, a = AIRPORTS[icao];
  const body = !w || (w.loading && w.raw == null) ? '<p class="hint" style="margin:0">Loading the weather&hellip;</p>'
    : !m ? `<p class="hint" style="margin:0">No current weather report for ${esc(icao)}.</p>`
    : `<dl class="kv brief-kv"><dt>Wind</dt><dd>${esc(m.wind || "Not reported")}</dd><dt>Visibility</dt><dd>${esc(m.vis || "Not reported")}</dd>
        <dt>Sky</dt><dd>${esc(m.sky || "Not reported")}</dd><dt>Temperature</dt><dd>${esc(m.temp || "Not reported")}</dd><dt>Altimeter</dt><dd>${esc(m.altimeter || "Not reported")}</dd>
        <dt>Observed</dt><dd>${esc(m.time.slice(2, 6))}Z, day ${esc(m.time.slice(0, 2))}</dd></dl>
       <p class="brief-raw mono">${esc(w.raw)}</p>`;
  return `<div class="card"><header>${title}: ${apt(icao)}<span class="sp"></span>${m?.category ? `<span class="tag ${WX_CAT[m.category][0]}" title="${WX_CAT[m.category][1]}">${m.category}</span>` : ""}</header>
    <div class="body"><p style="margin:0 0 12px"><b>${esc(a?.name || icao)}</b><span class="muted">${a?.city ? ` &middot; ${esc(a.city)}` : ""}${a?.country ? `, ${esc(a.country)}` : ""}</span></p>${body}</div></div>`;
}

view.brief = arg => {
  const [code, dep, arr] = String(arg || "").split("-"), a = AL[code], A = AIRPORTS[dep], B = AIRPORTS[arr];
  const back = '<a href="#/schedules" style="color:var(--dawn)">Back to Schedules</a>';
  if (!a || !A || !B) return page("Flight not found", "", `<a class="btn" href="#/schedules">Back to Schedules</a>`);
  const legs = legsOf(code);
  const title = `${alBadge(code)} ${esc(A.city || A.name)} to ${esc(B.city || B.name)}`, sub = `${esc(a.name)} &middot; <span class="mono">${dep} &rarr; ${arr}</span> &middot; ${back}`;
  if (!legs) return page(title, sub, '<div class="card"><div class="empty">Loading flights&hellip;</div></div>');
  const nm = Math.round(distNm(A, B)), intl = A.country && B.country && A.country !== B.country;
  const flights = [...importsOf(code, legs), ...legs].filter(l => l.dep === dep && l.arr === arr).sort((x, y) => x.flight.localeCompare(y.flight, "en", { numeric: true }));
  const bidIds = new Set(st.bids.map(b => b.id + b.dep)), open = flights.filter(x => !bidIds.has(x.id + x.dep) && (!x.imp || rated(x.type)));
  const c = career(), types = flyable(code).filter(t => fitsRange(t, nm)).sort((x, y) => rateFor(y) - rateFor(x) || AIRCRAFT[y].kt - AIRCRAFT[x].kt);
  const mine = owns(code), where = `data-airline="${code}" data-dep="${dep}" data-arr="${arr}"`;
  const hdg = Math.round(bearing(A, B)) || 360;
  const bidBox = !mine ? `<p class="hint" style="margin:0">You do not own ${esc(a.name)}. Buy it in <a href="#/airline/${code}" style="color:var(--dawn)">Career Upgrades</a> to bid on its flights.</p>`
    : !flights.length ? '<p class="hint" style="margin:0">This route is not on the schedule any more.</p>'
    : !types.length && !open.some(x => x.imp) ? `<p class="hint" style="margin:0">None of the aircraft you are rated on at ${esc(a.name)} can fly ${nm.toLocaleString("en-US")} nm. <a href="#/airline/${code}" style="color:var(--dawn)">Type ratings</a>.</p>`
    : !open.length ? '<p style="margin:0"><span class="tag teal">Bid</span> <span class="muted">Every flight on this route is already in your bids.</span></p>'
    : `<div class="row" style="gap:10px;flex-wrap:wrap;align-items:flex-end">
        <div><label class="f" for="schedNum">Flight number</label><select id="schedNum" style="width:auto">${open.filter(x => x.imp || types.length).map(x => `<option value="${x.id}">${esc(x.flight)}${x.imp ? ` (real ${esc(x.type)} flight)` : ""}</option>`).join("")}</select></div>
        <div ${types.length ? "" : "hidden"}><label class="f" for="schedType">Aircraft</label><select id="schedType" style="width:auto">${types.map(t => `<option value="${t}">${acName(t)}</option>`).join("")}</select></div>
        <button class="btn pri" data-act="bid-num" ${where}>Add to my bids</button></div>
       ${dep === st.location ? "" : `<p class="hint">You are at ${esc(st.location || "no airport")}. You can bid now, but you have to be at ${dep} to fly it (<a href="#/airfare" style="color:var(--dawn)">Purchase Airfare</a>).</p>`}`;
  return page(title, sub, `
    <div class="stats brief-stats">
      <div class="stat hl"><b>${nm.toLocaleString("en-US")} nm</b><span>Distance</span></div>
      <div class="stat"><b>${String(hdg).padStart(3, "0")}&deg;</b><span>Initial course</span></div>
      <div class="stat"><b>${types.length ? fmtDuration(blockMinutes(nm, AIRCRAFT[types[0]].kt)) : "-"}</b><span>Block time${types.length ? `, ${esc(types[0])}` : ""}</span></div>
      <div class="stat"><b>${intl ? "International" : "Domestic"}</b><span>$${intl ? FLIGHT_BONUS.intl : FLIGHT_BONUS.dom} bonus per flight hour</span></div>
    </div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Route</header><div class="map" id="map"></div></div>
      <div>
        <div class="card"><header>Bid on this flight<span class="sp"></span><a class="btn sm ghost" href="${faLink(dep, arr)}" target="_blank" rel="noopener" title="Today's real flights ${dep} to ${arr} on FlightAware">FlightAware</a></header>
          <div class="body">${bidBox}<p class="hint">${flights.length} ${flights.length === 1 ? "flight number" : "flight numbers"} on this route${flights.length ? `: ${flights.slice(0, 12).map(x => esc(x.flight)).join(", ")}${flights.length > 12 ? ` and ${flights.length - 12} more` : ""}` : ""}. See today's real flights, with their times and aircraft, on FlightAware.</p></div></div>
        <div class="card" style="margin-top:16px"><header>Your aircraft for this route</header>${table([
          { h: "Aircraft", cell: t => acName(t) }, { h: "Block", cls: "r", cell: t => fmtDuration(blockMinutes(nm, AIRCRAFT[t].kt)) },
          { h: "Pay", cls: "r", cell: t => `<span class="mono">${fmtMoney(payFor(t, blockMinutes(nm, AIRCRAFT[t].kt), c))}</span>` },
          { h: "Bonus", cls: "r", cell: t => { const min = blockMinutes(nm, AIRCRAFT[t].kt); return `<span class="mono">${fmtMoney(flightBonuses({ minutes: min, rate: rateFor(t, c), intl, cargo: !!a.cargo }).total)}</span>`; } },
        ], types, { empty: `No aircraft you are rated on at ${esc(a.name)} can fly this route.` })}
          <div class="body" style="padding-top:0"><p class="hint">Planned figures. You are paid for the time you actually fly; the bonus is not taxed.</p></div></div>
      </div>
    </div>
    <div class="grid g2" style="margin-top:16px;align-items:start">${wxCard("Departure", dep)}${wxCard("Destination", arr)}</div>
    <p class="hint">Weather is the latest report from VATSIM's weather service, for flight simulation only.</p>`);
};
view.brief.after = arg => {
  const [, dep, arr] = String(arg || "").split("-"), A = AIRPORTS[dep], B = AIRPORTS[arr];
  if (!A || !B) return;
  const m = makeMap("map", [(A.lat + B.lat) / 2, (A.lon + B.lon) / 2], 4);
  if (m) drawRoutes(m, [{ dep, arr }]);
  loadWx([dep, arr]);
};

/* ---------- one airline's stock page ---------- */

// The hub's page for one airline (/tropo/stocks/CODE): price history, flying hours, holders, pilots.
const stockPage = { code: "", data: null, at: 0, failed: false };
async function loadStock(code) {
  stockPage.at = Date.now();
  const r = await Auth.api("GET", `stocks/${code}`);
  if (stockPage.code !== code) return;
  stockPage.failed = !r.ok;
  if (r.ok) stockPage.data = r;
  if (location.hash === `#/stock/${code}`) render();
}
const STOCK_RANGES = [["1W", 7], ["1M", 30], ["3M", 90], ["All", 0]];
const dayLabel = (day, year = false) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(year ? { year: "numeric" } : {}) });
/** How a share price moves, in words, from the hub's rules (the first rules, without `maxMove`, compared two weeks). */
function stockHow(R) {
  if (!R.maxMove) return `Only flights filed by TropoCARS count. Each day an airline moves up to ${R.dailyCap * 100}%, by how many more (or fewer) hours all pilots flew for it in the last 7 days than in the 7 before.`;
  const base = R.baseChance * 100, w = R.shareWeight ?? 1;
  return `Every share moves once a day, at 0000Z, up or down by a random 0 to ${R.maxMove * 100}% of its price. Flying sets the odds: an airline's chance of rising is ${base}% plus ${w === 0.5 ? "half " : w === 1 ? "" : `${w} times `}its share of all the hours Tropo pilots flew that day. `
    + `An airline nobody flew has an even chance; one with 40% of the day's flying rises ${base + 40 * w} times in 100. A share never falls below ${fmtMoney(R.minPrice)}. Only flights filed by TropoCARS count.`;
}

/** The chart's points for the chosen range: [{ day, v }] in dollars. "All" starts a week before the first price move, 30 days at least. */
function stockSeries(a, d) {
  const days = STOCK_RANGES.find(r => r[0] === ui.stock.range)?.[1]
    || Math.max(30, d.history.length ? Math.round((Date.parse(d.day) - Date.parse(d.history.map(h => h[0]).sort()[0])) / 86400000) + 8 : 0);
  return priceSeries(d.history, d.m, d.day, days).map(p => ({ day: p.day, v: sharePrice(a.value, p.m) }));
}

view.stock = code => {
  const a = AL[code];
  if (!a) return page("Airline not found", "", '<a class="btn" href="#/stocks">Back to the Stock Market</a>');
  if (stockPage.code !== code) Object.assign(stockPage, { code, data: null, at: 0, failed: false });
  const d = stockPage.data, back = '<a href="#/stocks" style="color:var(--dawn)">Stock Market</a>';
  if (!d) return page(`${alBadge(code)} ${esc(a.name)}`, back, `<div class="card"><div class="empty">${stockPage.failed ? "This airline's market page could not be loaded. Try again in a minute." : "Loading the market&hellip;"}</div></div>`);
  const R = d.rules, price = sharePrice(a.value, d.m), base = sharePrice(a.value, 1), prev = sharePrice(a.value, d.m / (1 + d.d));
  const move = Math.round((price - prev) * 100) / 100, since = d.m - 1, pts = stockSeries(a, d);
  const hi = Math.max(...pts.map(p => p.v)), lo = Math.min(...pts.map(p => p.v)), first = pts[0].v, rangeMove = first ? price / first - 1 : 0;
  const arrow = v => (v > 0 ? "&#9650;" : v < 0 ? "&#9660;" : ""), tone = v => (v > 0 ? "pos" : v < 0 ? "neg" : "muted");
  const pos = d.mine?.pos?.[code], worth = pos ? pos.n * price : 0, gain = pos ? worth - pos.cost : 0;
  const changed = pts.filter((p, i) => i === 0 || p.v !== pts[i - 1].v || i === pts.length - 1);
  const maxH = Math.max(1, ...d.hours.map(h => h[1]));
  const kv = rows => `<dl class="kv stock-kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const tab = r => `<button class="btn sm ${ui.stock.range === r ? "pri" : ""}" data-act="stock-range" data-r="${r}" aria-pressed="${ui.stock.range === r}">${r}</button>`;
  return page(`${alBadge(code)} ${esc(a.name)}`, `<span class="mono">TROPO: ${esc(code)}</span> &middot; ${a.category} &middot; ${a.region} &middot; ${back}`, `
    <div class="card stock-head"><div class="body">
      <div class="stock-quote"><b class="mono">${fmtMoney(price)}</b>
        <span class="mono ${tone(move)}">${arrow(move)} ${move > 0 ? "+" : move < 0 ? "-" : ""}${fmtMoney(Math.abs(move))} (${d.d ? pct(d.d) : "0.0%"})</span><span class="muted">last trading day</span></div>
      <p class="hint" style="margin:4px 0 0">Closing price for ${dayLabel(d.day, true)} (UTC). Prices move once a day, at 0000Z.</p>
      <div class="row" style="margin-top:14px"><span class="muted" style="font-size:12px">${ui.stock.range === "All" ? "Since" : "From"} ${dayLabel(pts[0].day, true)}: <span class="mono ${tone(rangeMove)}">${arrow(rangeMove)} ${pct(rangeMove)}</span></span>
        <span class="sp acts" role="group" aria-label="Chart range">${STOCK_RANGES.map(r => tab(r[0])).join("")}</span></div>
      <div class="stock-chart" id="stockChart"></div>
      ${d.history.length ? "" : '<p class="hint">This share has not moved yet. Prices move once a day.</p>'}
      <details class="stock-table"><summary>Price history as a table</summary>${table([
        { h: "Day (UTC)", cell: p => dayLabel(p.day, true) }, { h: "Closing price", cls: "r", cell: p => `<span class="mono">${fmtMoney(p.v)}</span>` },
      ], [...changed].reverse())}<p class="hint" style="padding:0 12px 12px">The first and last day of the range, and each day the price changed.</p></details>
    </div></div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Key figures</header><div class="body">${kv([
        ["Previous close", fmtMoney(prev)], ["High in range", fmtMoney(hi)], ["Low in range", fmtMoney(lo)],
        ["Listing price", fmtMoney(base)], ["Since listing", `<span class="${tone(since)}">${arrow(since)} ${pct(since)}</span>`],
        ["Company value", fmtMoney(Math.round(a.value * d.m))], ["Dividend a share", `${fmtMoney(Math.round(price * R.dividend * 100) / 100)} per day flown`],
        ["Held by", `${d.holders} ${d.holders === 1 ? "pilot" : "pilots"}, ${d.shares.toLocaleString("en-US")} ${d.shares === 1 ? "share" : "shares"}`],
        ["Most one pilot can hold", `${R.sharesMax} shares`],
      ])}</div></div>
      <div class="card"><header>Your shares<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Balance ${fmtMoney(st.balance)}</span></header><div class="body">
        ${kv([["Shares", `${pos?.n || 0} of ${R.sharesMax}`], ["Worth now", fmtMoney(worth)], ["Paid", fmtMoney(pos?.cost || 0)],
          ["Gain", `<span class="${tone(gain)}">${arrow(gain)} ${gain < 0 ? "-" : ""}${fmtMoney(Math.abs(gain))}</span>`]])}
        <form data-form="stock-trade" class="row" style="gap:10px;margin-top:14px;flex-wrap:wrap">
          <input type="hidden" name="airline" value="${code}">
          <input type="number" name="shares" min="1" max="${R.sharesMax}" step="1" required placeholder="Shares" aria-label="Shares" style="width:110px">
          <button class="btn pri" type="submit" name="side" value="buy">Buy</button>
          <button class="btn" type="submit" name="side" value="sell" ${pos ? "" : "disabled"}>Sell</button></form>
        ${formMsg("stock-trade")}
        <p class="hint">Every trade has a ${R.fee * 100}% fee, and ${R.gainsTax * 100}% of the profit on a sale goes in tax.</p></div></div>
    </div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Flying that moves the price<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Hours a day, last 14 days</span></header><div class="body">
        <div class="stock-hours" role="img" aria-label="Hours flown for ${esc(a.name)} on each of the last 14 days">${d.hours.map(([day, h]) =>
          `<div class="col" title="${dayLabel(day)}: ${h.toFixed(1)} h"><i style="height:${h ? Math.max(4, (h / maxH) * 100) : 0}%"></i></div>`).join("")}</div>
        <div class="row muted" style="font-size:11px;margin-top:6px"><span>${dayLabel(d.hours[0][0])}</span><span class="sp">${dayLabel(d.hours[13][0])}</span></div>
        ${kv(R.maxMove ? [[`Flown ${dayLabel(d.day)}`, `${d.dayHours.toFixed(1)} h of ${d.total.toFixed(1)} h on Tropo`], ["Share of that day's flying", pct(d.total ? d.dayHours / d.total : 0).replace(/^\+/, "")],
          ["Chance it rose that day", `${Math.round(Math.min(1, R.baseChance + (R.shareWeight ?? 1) * (d.total ? d.dayHours / d.total : 0)) * 100)}%`], ["Last 7 days", `${d.h.toFixed(1)} h`]] : [["Last 7 days", `${d.h.toFixed(1)} h`], ["7 days before", `${d.hPrev.toFixed(1)} h`]])}
        <p class="hint">${stockHow(R)}</p></div></div>
      <div class="card"><header>About ${esc(a.name)}<span class="sp"></span><a class="btn sm" href="#/airline/${code}">Airline page</a></header><div class="body">${kv([
        ["Pilots flying for it", d.pilots.toLocaleString("en-US")], ["Flights filed", d.flights.toLocaleString("en-US")], ["Hours flown", `${d.flownHours.toLocaleString("en-US")} h`],
        ["Kind", `${a.category}, ${a.region}`], ["Price to buy the airline", fmtMoney(a.value)],
        ["Routes", `${a.pairs.toLocaleString("en-US")} (${a.legs.toLocaleString("en-US")} flights)`], ["Longest route", `${a.longest.toLocaleString("en-US")} nm`],
        ["Crew bases", a.hubs.map(h => `<span title="${aptTitle(h)}">${esc(h)}</span>`).join(", ")],
        ["Fleet", `<span style="font-family:var(--ui);white-space:normal">${a.types.map(acName).join(", ")}</span>`],
      ])}</div></div>
    </div>`);
};
view.stock.after = code => {
  const a = AL[code], d = stockPage.data;
  if (!a) return;
  if (d && stockPage.code === code) drawStockChart($("#stockChart"), stockSeries(a, d), sharePrice(a.value, 1));
  if (Date.now() - stockPage.at > 30000) loadStock(code);
};
/**
 * Draws a share's price line into `box`: one series, a dashed line at the listing price when it is in view,
 * a crosshair with a readout on hover, touch or the arrow keys. Sized to the box, so it is redrawn on resize.
 */
function drawStockChart(box, pts, base) {
  if (!box || !pts.length) return;
  const W = Math.max(280, box.clientWidth), H = 300, M = { t: 14, r: 64, b: 26, l: 10 }, pw = W - M.l - M.r, ph = H - M.t - M.b;
  let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  const pad = Math.max((hi - lo) * 0.12, hi * 0.01);
  lo -= pad; hi += pad;
  const x = i => M.l + (pts.length > 1 ? (i / (pts.length - 1)) * pw : pw / 2), y = v => M.t + (1 - (v - lo) / (hi - lo)) * ph;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
  const ticks = niceTicks(lo, hi, 6), cents = hi - lo < 4, money = v => (cents ? fmtMoney(v) : `$${Math.round(v).toLocaleString("en-US")}`);
  const every = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor(pw / 120)))), last = pts.length - 1;
  const xl = pts.map((p, i) => i).filter(i => (last - i) % every === 0);
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" tabindex="0" role="img" aria-label="Share price from ${dayLabel(pts[0].day, true)} to ${dayLabel(pts[last].day, true)}: ${fmtMoney(pts[0].v)} to ${fmtMoney(pts[last].v)}. Use the arrow keys to read each day.">
    ${ticks.map(t => `<line class="grid" x1="${M.l}" x2="${M.l + pw}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="ax" x="${M.l + pw + 8}" y="${(y(t) + 4).toFixed(1)}">${money(t)}</text>`).join("")}
    ${xl.map(i => `<text class="ax" x="${x(i).toFixed(1)}" y="${H - 7}" text-anchor="${i === last ? "end" : "middle"}">${dayLabel(pts[i].day)}</text>`).join("")}
    ${base > lo && base < hi ? `<line class="ref" x1="${M.l}" x2="${M.l + pw}" y1="${y(base).toFixed(1)}" y2="${y(base).toFixed(1)}"/><text class="ax ref-l" x="${M.l + 4}" y="${(y(base) - 5).toFixed(1)}">Listing price ${fmtMoney(base)}</text>` : ""}
    <path class="area" d="${line} L${x(last).toFixed(1)} ${M.t + ph} L${x(0).toFixed(1)} ${M.t + ph} Z"/>
    <path class="line" d="${line}"/>
    <circle class="dot" cx="${x(last).toFixed(1)}" cy="${y(pts[last].v).toFixed(1)}" r="4"/>
    <g class="cross off"><line class="hair" y1="${M.t}" y2="${M.t + ph}"/><circle class="dot" r="4.5"/></g>
  </svg><div class="tip" hidden><b></b><span></span></div>`;
  const svg = box.querySelector("svg"), cross = box.querySelector(".cross"), tip = box.querySelector(".tip");
  let at = -1;
  const show = i => {
    at = Math.max(0, Math.min(last, i));
    const px = x(at), py = y(pts[at].v);
    cross.classList.remove("off");
    cross.querySelector(".hair").setAttribute("x1", px); cross.querySelector(".hair").setAttribute("x2", px);
    cross.querySelector(".dot").setAttribute("cx", px); cross.querySelector(".dot").setAttribute("cy", py);
    tip.querySelector("b").textContent = fmtMoney(pts[at].v);
    tip.querySelector("span").textContent = dayLabel(pts[at].day, true);
    tip.hidden = false;
    const tw = tip.offsetWidth, left = px + 12 + tw > W - M.r ? px - 12 - tw : px + 12;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${Math.max(0, py - 44)}px`;
  };
  const hide = () => { at = -1; cross.classList.add("off"); tip.hidden = true; };
  svg.addEventListener("pointermove", e => { const r = svg.getBoundingClientRect(); show(Math.round(((e.clientX - r.left) * (W / r.width) - M.l) / pw * last)); });
  svg.addEventListener("pointerleave", hide);
  svg.addEventListener("focus", () => { if (at < 0) show(last); });
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", e => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -last, End: last }[e.key];
    if (!step) return;
    e.preventDefault();
    show((at < 0 ? last : at) + step);
  });
}
let stockResize = 0;
window.addEventListener("resize", () => { clearTimeout(stockResize); stockResize = setTimeout(() => { if (location.hash.startsWith("#/stock/")) view.stock.after(location.hash.split("/")[2]); }, 150); });

/* ---------- profile and Pilot Shop ---------- */

const ITEM = Object.fromEntries(PROFILE_ITEMS.map(i => [i.id, i]));
/** The pilot's profile: what they bought in the Pilot Shop and what they wear. */
function profile() {
  const p = st.profile ||= {};
  p.owned = (p.owned || []).filter(id => ITEM[id]);
  p.badges = (p.badges || []).filter(id => p.owned.includes(id) && ITEM[id].kind === "badge").slice(0, MAX_BADGES);
  for (const k of ["title", "banner"]) if (!p.owned.includes(p[k]) || ITEM[p[k]].kind !== k) p[k] = null;
  return p;
}
/** A pilot's profile card. `worn` is {title, banner, badges} of item ids (the pilot's own, or a friend's from the hub). */
function profileCard(name, worn, sub = "") {
  const w = worn || {}, banner = ITEM[w.banner]?.kind === "banner" ? ITEM[w.banner].look : "", title = ITEM[w.title]?.kind === "title" ? ITEM[w.title].name : "";
  const badges = (Array.isArray(w.badges) ? w.badges : []).map(id => ITEM[id]).filter(i => i?.kind === "badge").slice(0, MAX_BADGES);
  return `<div class="profile ${banner ? "worn" : ""}" ${banner ? `style="background:${banner}"` : ""}>
    <div class="badge-ico">${esc(name[0] || "?")}</div>
    <div class="who"><b>${esc(name)}</b>${title ? `<span class="title">${esc(title)}</span>` : ""}${sub ? `<span class="sub">${sub}</span>` : ""}</div>
    <span class="sp"></span>${badges.map(i => `<span class="emblem" title="${esc(i.name)}">${i.look}</span>`).join("")}</div>`;
}

view.shop = () => {
  const p = profile(), KIND = { title: "Titles", banner: "Banners", badge: "Badges" };
  const cell = it => {
    const own = p.owned.includes(it.id), on = it.kind === "badge" ? p.badges.includes(it.id) : p[it.kind] === it.id;
    return `<div class="item ${on ? "on" : ""}">
      ${it.kind === "banner" ? `<div class="swatch" style="background:${it.look}"></div>` : it.kind === "badge" ? `<div class="swatch"><span class="emblem">${it.look}</span></div>` : `<div class="swatch"><span class="title">${esc(it.name)}</span></div>`}
      <div class="row"><b>${esc(it.name)}</b><span class="sp"></span>${own
        ? `<button class="btn sm ${on ? "" : "pri"}" data-act="shop-wear" data-id="${it.id}">${on ? "Take off" : "Wear"}</button>`
        : `<button class="btn sm pri" data-act="shop-buy" data-id="${it.id}" ${st.balance < it.price ? 'disabled title="Not enough balance"' : ""}>Buy ${fmtMoney(it.price)}</button>`}</div></div>`;
  };
  return page("Pilot Shop", "Titles, banners and badges for your profile. Your friends see what you wear.", `
    <div class="card"><header>Your profile</header><div class="body">${profileCard(pilotName(), p, st.location ? `Now at ${st.location}` : "")}
      ${Auth.getPilot() ? "" : '<p class="hint"><a href="#/signin" style="color:var(--dawn)">Sign in</a> so friends can see it.</p>'}</div></div>
    ${Object.entries(KIND).map(([kind, label]) => `<div class="card" style="margin-top:16px"><header>${label}<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${kind === "badge" ? `Wear up to ${MAX_BADGES}` : "Wear one at a time"}</span></header>
      <div class="body"><div class="shop">${PROFILE_ITEMS.filter(i => i.kind === kind).map(cell).join("")}</div></div></div>`).join("")}`);
};

view.airfare = () => {
  const here = AIRPORTS[st.location], q = (ui.fare.q || "").trim().toUpperCase();
  const hubs = new Set(Object.values(st.owned).flatMap(o => o.hubs));
  let rows = Object.values(AIRPORTS).filter(a => a.icao !== st.location).map(a => ({ ...a, nm: distNm(here, a), base: hubs.has(a.icao) }));
  // With no search: your crew bases, then the 25 nearest airports.
  rows = q ? rows.filter(a => a.icao.includes(q) || a.name.toUpperCase().includes(q) || a.city.toUpperCase().includes(q))
    : [...rows.filter(a => a.base), ...rows.filter(a => !a.base).sort((a, b) => a.nm - b.nm).slice(0, 25)];
  rows = rows.sort((a, b) => b.base - a.base || a.nm - b.nm).slice(0, 60);
  return page("Purchase Airfare", `You are at <b class="code">${st.location}</b> ${aptTitle(st.location)}. Take a seat to reposition without flying.${AIRFARE_FREE ? " <b>Airfare is free for now.</b>" : ""}`, `
    <div class="card"><header>Where to?<span class="sp"></span><input type="search" data-f="fare.q" value="${esc(ui.fare.q || "")}" placeholder="Search ICAO, airport or city" style="max-width:260px"></header>${table([
    { h: "Airport", cell: a => `${apt(a.icao)} <span class="muted">${esc(a.name)}${a.city ? `, ${esc(a.city)}` : ""}</span>${a.base ? ' <span class="tag teal">Crew base</span>' : ""}` },
    { h: "Distance", cls: "r", cell: a => `${Math.round(a.nm).toLocaleString("en-US")} nm` },
    { h: "Fare", cls: "r", cell: a => (fareTo(a.nm) ? `<span class="price">${fmtMoney(fareTo(a.nm))}</span>` : '<span class="pos mono">Free</span>') },
    { h: "", cls: "r", cell: a => `<button class="btn sm pri" data-act="jump" data-to="${a.icao}" ${st.balance < fareTo(a.nm) ? "disabled" : ""}>${fareTo(a.nm) ? "Buy" : "Go"}</button>` },
  ], rows, { empty: "No airport matches that search." })}</div>`);
};

view.assets = () => {
  const codes = Object.keys(st.owned);
  const worth = codes.reduce((s, c) => s + AL[c].value, 0) + st.ratings.reduce((s, id) => s + RATING[id].price, 0);
  const c = career();
  return page("Career Assets", `${codes.length} airlines &middot; ${st.ratings.length} type ratings &middot; purchase value <b class="price">${fmtMoney(worth)}</b>`, `
    <div class="grid g2">${codes.map(code => `
    <div class="card"><header><a href="#/airline/${code}">${alBadge(code, true)}</a><span class="sp"></span><a class="btn sm" href="#/airline/${code}">Move crew base</a></header><div class="body">
      <div class="muted" style="font-size:12px">Crew base</div><div class="hubs">${st.owned[code].hubs.map(h => `<span class="hub ${h === st.location ? "here" : ""}">${h}</span>`).join("")}</div>
      <div class="muted" style="font-size:12px;margin-top:14px">Aircraft you can fly here</div><div class="hubs">${flyable(code).map(t => `<span class="hub locked" title="${acName(t)}">${t}</span>`).join("") || '<span class="muted">None yet: you hold no rating for its aircraft.</span>'}</div>
    </div></div>`).join("")}</div>
    ${st.bond ? `<div style="margin-top:16px">${bondCard()}</div>` : ""}
    <div class="card" style="margin-top:16px"><header>Type ratings<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Free to train at an airline of yours that flies the type; yours for good, everywhere</span></header>${table([
      { h: "Rating", cell: g => `<b>${esc(g.name)}</b>` },
      { h: "Pay group", cell: g => `<span class="muted">${esc(g.group.name)}</span>` },
      { h: "Your pay / h", cls: "r", cell: g => `<span class="mono">${fmtMoney(groupRate(g.group, c))}</span>` },
      { h: "Training bond", cls: "r", cell: g => `<span class="mono">${fmtMoney(g.price)}</span>` },
      { h: "", cls: "r", cell: g => {
        if (st.ratings.includes(g.id)) return st.bond?.rating === g.id ? '<span class="tag warn">Bond open</span>' : '<span class="tag teal">Rated</span>';
        const at = codes.find(c => AL[c].types.some(t => RATING_OF[t] === g));   // an airline of yours that can train you
        return at ? `<button class="btn sm pri" data-act="buy-rating" data-code="${at}" data-id="${g.id}" ${st.bond ? 'disabled title="Clear your open training bond first"' : ""} title="Trained by ${esc(AL[at].name)}">Train free</button>`
          : '<span class="muted" style="font-size:12px">None of your airlines fly it</span>';
      } },
    ], RATINGS)}</div>`);
};

view.pay = () => {
  const c = career();
  return page("Pay Scales", "One global scale, the same at every airline: your pay on an aircraft comes with you when you buy another airline.", `
    <div class="grid g2" style="align-items:start">
      <div class="card"><header>Hourly pay</header><div class="body">
        <p style="margin-top:0">Each aircraft group has a starting rate per block hour. Your rate on a group rises <b>$${PAY_STEP} an hour for every ${PAY_STEP_HOURS} hours</b> you fly it.</p>
        <p class="hint">Type ratings are taken one aircraft at a time (the A320 and the 737 are separate ratings), but hours count per pay group: time on the A320 also raises your 737 pay.</p></div></div>
      <div class="card"><header>Flight bonuses<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Not taxed</span></header><div class="body">
        <dl class="kv" style="margin:0"><dt>International flight</dt><dd>$${FLIGHT_BONUS.intl} per flight hour</dd><dt>Domestic flight</dt><dd>$${FLIGHT_BONUS.dom} per flight hour</dd>
          <dt>Cargo flight (red eye bonus)</dt><dd>${FLIGHT_BONUS.cargoHours} hours of your pay</dd></dl>
        <p class="hint">Paid with each flight TropoCARS files, on the time you flew. International means the flight ends in a different country than it started in. A cargo airline's flight earns the red eye bonus on top of the international or domestic one.</p></div></div>
      <div class="card"><header>Sector bonus</header><div class="body">
        <p style="margin-top:0">Fly <b>more than ${BONUS_AFTER} flights in a day</b> and you earn ${BONUS_PER_FLIGHT * 100}% of that day's flight pay for every flight over ${BONUS_AFTER}. Six flights paying $500 in total earn 15%: $75.</p>
        <p class="hint">Days run on UTC and the bonus is paid when the day ends, at 0000Z. It is worked out on the day's pay before tax and is not taxed.</p></div></div>
    </div>
    <div class="card" style="margin-top:16px"><header>Income tax<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Charged at 0000Z on the day's flight pay</span></header><div class="body">
      <p style="margin-top:0">Each rate applies only to the part of the day's flight pay inside its bracket. A day paying $10,000 is taxed ${fmtMoney(incomeTax(10000))} (${(incomeTax(10000) / 100).toFixed(1)}%). Flight bonuses, sector bonuses and money from friends are not taxed.</p>
      <p class="hint">${todayLine()}</p></div>${table([
      { h: "Day's flight pay", cell: r => r.to === Infinity ? `${fmtMoney(r.from)} or more` : `${fmtMoney(r.from)} to ${fmtMoney(r.to - 0.01)}` },
      { h: "Rate on that part", cls: "r", cell: r => `<span class="mono">${Math.round(r.rate * 100)}%</span>` },
    ], TAX_BRACKETS.map(([to, rate], i) => ({ from: i ? TAX_BRACKETS[i - 1][0] : 0, to, rate })))}</div>
    <div class="card" style="margin-top:16px">${table([
      { h: "Aircraft", cell: g => `<b>${esc(g.name)}</b><div class="muted" style="font-size:12px;white-space:normal">${esc(g.aircraft)}</div>` },
      { h: "Starts at", cls: "r", cell: g => `<span class="mono">${fmtMoney(g.start)}/h</span>` },
      { h: "Training bond per rating", cls: "r", cell: g => `<span class="price">${fmtMoney(g.rating)}</span>` },
      { h: "Rated", cls: "r", cell: g => { const all = RATINGS.filter(r => r.group === g), n = all.filter(r => st.ratings.includes(r.id)).length; return n ? `<span class="tag teal" title="${all.filter(r => st.ratings.includes(r.id)).map(r => esc(r.name)).join(", ")}">${n} of ${all.length}</span>` : `<span class="muted">0 of ${all.length}</span>`; } },
      { h: "Your hours", cls: "r", cell: g => `<span class="mono">${((c[g.id] || 0) / 60).toFixed(1)}</span>` },
      { h: "Your pay", cls: "r", cell: g => `<span class="mono ${holds(g) ? "pos" : ""}">${fmtMoney(groupRate(g, c))}/h</span>` },
    ], PAY_GROUPS)}</div>`);
};

/* ---------- friends ---------- */

// What the hub says about the pilot's friends; loaded when a friends page opens.
const social = { for: null, data: null, found: null, pilots: {} };
async function loadFriends() {
  const id = Auth.getPilot()?.id || null;
  if (social.for !== id) Object.assign(social, { for: id, data: null, found: null, pilots: {} });
  social.at = Date.now();
  if (!id) return;
  const r = await Auth.api("GET", "friends");
  const w = r.ok ? await Auth.api("GET", "wagers") : null;
  if (r.ok && social.for === id) { social.data = r; social.wagers = w?.ok ? w : null; if (/^#\/friends?(\/|$)/.test(location.hash)) render(); }
}
const sendLeft = () => Math.max(0, Math.round(((social.data?.limit || 0) - (social.data?.sent7 || 0)) * 100) / 100);
function sendCard(to) {
  const d = social.data, friends = d?.friends || [];
  if (!friends.length) return "";
  return `<div class="card"><header>Send money<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${fmtMoney(sendLeft())} left of ${fmtMoney(d.limit)} this 7-day period</span></header><div class="body">
    ${started() ? `<form data-form="friend-send" class="row" style="gap:10px;flex-wrap:wrap">
      <select name="id" aria-label="Friend" style="flex:1;min-width:150px">${friends.map(f => `<option value="${f.id}" ${f.id === to ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select>
      <input type="number" name="amount" min="0.01" max="${Math.min(sendLeft(), st.balance)}" step="0.01" required placeholder="Amount" aria-label="Amount" style="width:130px">
      <button class="btn pri" type="submit">Send</button></form>
    <p class="hint">Your balance is ${fmtMoney(st.balance)}. You can send up to ${fmtMoney(d.limit)} in any 7 days, to all friends together. Money you receive does not count.</p>${formMsg("friend-send")}`
    : '<p class="hint" style="margin:0">Pick your first airline to send money.</p>'}</div></div>`;
}

/** Wagers with friends: who lands softer on their next TropoCARS flight. */
function wagerCard() {
  const d = social.data, w = social.wagers;
  if (!d?.friends.length || !w) return "";
  const fpm = v => (v === null ? "not flown yet" : `${v} fpm`), left = t => { const h = Math.max(0, Math.round((t - Date.now()) / 3600000)); return h >= 48 ? `${Math.round(h / 24)} days` : `${h} hours`; };
  const status = x => x.state === "offered" ? (x.mine ? `Waiting for ${esc(x.with.name)} to answer (${left(x.endsAt)} left)` : `${esc(x.with.name)} wagers you on the softer landing (${left(x.endsAt)} to answer)`)
    : x.state === "open" ? `On: your landing ${fpm(x.myRate)}, theirs ${fpm(x.theirRate)} (${left(x.endsAt)} left to fly)`
    : x.state === "won" ? (x.won ? `<b class="pos">You won ${fmtMoney(x.amount)}</b>: ${fpm(x.myRate)} against ${x.theirRate === null ? "no flight" : fpm(x.theirRate)}` : `<b class="neg">You lost ${fmtMoney(x.amount)}</b>: ${x.myRate === null ? "no flight" : fpm(x.myRate)} against ${fpm(x.theirRate)}`)
    : x.state === "tie" ? `A tie at ${fpm(x.myRate)}: stakes returned` : x.state === "declined" ? "Declined: stake returned" : "Not flown or not answered in time: stakes returned";
  return `<div class="card" style="margin-top:16px"><header>Wagers<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">Softer landing on your next TropoCARS flight wins both stakes</span></header><div class="body">
    ${started() ? `<form data-form="wager-offer" class="row" style="gap:10px;flex-wrap:wrap">
      <select name="id" aria-label="Friend" style="flex:1;min-width:150px">${d.friends.map(f => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select>
      <input type="number" name="amount" min="1" max="${Math.min(w.maxStake, Math.floor(st.balance))}" step="1" required placeholder="Stake" aria-label="Stake" style="width:130px">
      <button class="btn pri" type="submit">Offer wager</button></form>
    <p class="hint">Up to ${fmtMoney(w.maxStake)}, one wager at a time with each friend. Your stake is held when you offer; theirs when they accept. Then each pilot's next flight filed by TropoCARS is their landing. If only one of you flies within 7 days, that pilot wins.</p>${formMsg("wager-offer")}`
    : '<p class="hint" style="margin:0">Pick your first airline to make a wager.</p>'}</div>
    ${w.wagers.length ? table([
      { h: "Friend", cell: x => esc(x.with.name) }, { h: "Stake", cls: "r", cell: x => `<span class="mono">${fmtMoney(x.amount)}</span>` },
      { h: "", cell: x => `<span style="white-space:normal">${status(x)}</span>` },
      { h: "", cls: "r", cell: x => x.state !== "offered" ? "" : `<span class="acts">${x.mine ? "" : `<button class="btn sm pri" data-act="wager-accept" data-id="${x.id}" ${st.balance < x.amount ? 'disabled title="Not enough balance"' : ""}>Accept</button>`}<button class="btn sm ghost" data-act="wager-decline" data-id="${x.id}">${x.mine ? "Withdraw" : "Decline"}</button></span>` },
    ], w.wagers) : ""}</div>`;
}

view.friends = () => {
  const head = "Add other Tropo pilots to see their logbook and current bids, and to send each other money.";
  if (!Auth.getPilot()) return page("Friends", head, `<div class="card"><div class="empty"><a href="#/signin" style="color:var(--dawn)">Sign in</a> to add friends.</div></div>`);
  const d = social.data;
  if (!d) return page("Friends", head, '<div class="card"><div class="empty">Loading friends&hellip;</div></div>');
  const linked = new Set([...d.friends, ...d.incoming, ...d.outgoing].map(p => p.id));
  const found = social.found && (social.found.length ? table([
    { h: "Pilot", cell: p => esc(p.name) },
    { h: "", cls: "r", cell: p => linked.has(p.id) ? '<span class="tag teal">Already added</span>' : `<button class="btn sm pri" data-act="friend-request" data-id="${p.id}">Send request</button>` },
  ], social.found) : '<p class="form-msg" role="alert">No pilot has exactly that name.</p>');
  const reqs = [...d.incoming.map(p => ({ ...p, inc: true })), ...d.outgoing];
  return page("Friends", head, `
    <div class="grid g2" style="align-items:start">
      <div class="card"><header>Add a friend</header><div class="body">
        <form data-form="friend-find" class="row" style="gap:10px"><input type="text" name="name" required minlength="2" maxlength="40" placeholder="Pilot name" style="flex:1;min-width:0"><button class="btn" type="submit">Find</button></form>
        <p class="hint">Type their pilot name exactly as it shows on Tropo. They get a request to accept.</p>${formMsg("friend-find")}</div>${found || ""}</div>
      ${sendCard()}
    </div>
    ${reqs.length ? `<div class="card" style="margin-top:16px"><header>Requests</header>${table([
      { h: "Pilot", cell: p => esc(p.name) }, { h: "", cell: p => `<span class="muted">${p.inc ? "wants to be your friend" : "waiting for their answer"}</span>` },
      { h: "", cls: "r", cell: p => `<span class="acts">${p.inc ? `<button class="btn sm pri" data-act="friend-accept" data-id="${p.id}">Accept</button>` : ""}<button class="btn sm ghost" data-act="friend-remove" data-id="${p.id}">${p.inc ? "Decline" : "Withdraw"}</button></span>` },
    ], reqs)}</div>` : ""}
    ${wagerCard()}
    <div class="card" style="margin-top:16px"><header>Your friends</header>${table([
      { h: "Pilot", cell: p => `<a href="#/friend/${p.id}" style="color:var(--dawn)"><b>${esc(p.name)}</b></a>${ITEM[p.profile?.title]?.kind === "title" ? ` <span class="muted">${esc(ITEM[p.profile.title].name)}</span>` : ""}` },
      { h: "Now at", cell: p => p.location ? `${apt(p.location)} <span class="muted city" title="${aptTitle(p.location)}">${aptCity(p.location)}</span>` : '<span class="muted">No career yet</span>' },
      { h: "Flights", cls: "r", cell: p => p.count }, { h: "Hours", cls: "r", cell: p => p.hours.toFixed(1) }, { h: "Bids", cls: "r", cell: p => p.bids },
      { h: "", cls: "r", cell: p => `<span class="acts"><a class="btn sm" href="#/friend/${p.id}">Logbook and bids</a><button class="btn sm ghost" data-act="friend-remove" data-id="${p.id}" data-name="${esc(p.name)}" data-ask="1">Remove</button></span>` },
    ], d.friends, { empty: "No friends yet. Find a pilot by name above." })}</div>`);
};
// Reloaded when the page opens, at most every 15 seconds (loading re-renders the page, which runs this again).
view.friends.after = () => { if (Auth.getPilot() && Date.now() - (social.at || 0) > 15000) { social.at = Date.now(); loadFriends(); } };

view.friend = id => {
  const back = '<a href="#/friends" style="color:var(--dawn)">Back to Friends</a>', p = social.pilots[id];
  if (!Auth.getPilot()) return view.friends();
  if (p === undefined) {
    social.pilots[id] = null;
    if (!social.data) loadFriends();
    Auth.api("GET", `friends/pilot?id=${encodeURIComponent(id)}`).then(r => { social.pilots[id] = r.ok ? r.pilot : false; if (location.hash === `#/friend/${id}`) render(); });
  }
  if (!p) return page("Friend", back, `<div class="card"><div class="empty">${p === false ? "That pilot is not one of your friends." : "Loading&hellip;"}</div></div>`);
  const flights = [...p.flights].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return page(esc(p.name), `${p.location ? `Now at <b class="code">${esc(p.location)}</b> ${aptTitle(p.location)} &middot; ` : ""}${p.count} ${p.count === 1 ? "flight" : "flights"}, ${p.hours.toFixed(1)} hours &middot; ${back}`, `
    ${profileCard(p.name, p.profile, rankOf(p.hours).name)}
    <div class="grid g2" style="align-items:start;margin-top:16px">
      <div class="card"><header>Current bids</header>${table([
        { h: "Flight", cell: flightCell }, { h: "Dep", cell: x => apt(x.dep) }, { h: "Arr", cell: x => apt(x.arr) }, { h: "Aircraft", cell: x => acName(x.type) },
        { h: "Block", cls: "r", cell: x => fmtDuration(x.minutes) },
      ], p.bids, { empty: `${esc(p.name)} has no bids right now.` })}</div>
      ${sendCard(id)}
    </div>
    <div class="card" style="margin-top:16px"><header>Logbook</header>${table([
      { h: "Flight", cell: flightCell }, { h: "Dep", cell: x => apt(x.dep) }, { h: "Arr", cell: x => apt(x.arr) },
      { h: "Aircraft", cell: x => acName(x.type) }, { h: "Flight time", cls: "r", cell: x => fmtDuration(x.minutes) },
      { h: "Distance", cls: "r", cell: x => `${x.distNm} nm` }, { h: "Landing", cls: "r", cell: x => `${x.landingRate} fpm` },
      { h: "Flown", cls: "r", cell: x => timeAgo(x.ts) + (x.divert ? ' <span class="tag warn">Diverted</span>' : "") },
    ], flights, { empty: `${esc(p.name)} has not flown yet.` })}</div>`);
};

// TropoCARS.zip of the newest release (built by .github/workflows/tropocars.yml from tropocars/).
const CARS_RELEASES = "https://github.com/djbrombizzle/vatflow/releases/latest/download/TropoCARS.zip";
view.tracker = () => page("TropoCARS", "The desktop app that records your flights and files them to your logbook.", `
  <div class="grid g2" style="align-items:start">
    <div class="card"><header>Download</header><div class="body">
      <p style="margin-top:0" class="muted">A small Windows app. Unzip it anywhere and run TropoCARS.exe: there is nothing to install.</p>
      <a class="btn pri" href="${CARS_RELEASES}">Download for Windows</a>
      <p class="hint">Windows may show a "Windows protected your PC" notice the first time, because the app is not signed: choose More info, then Run anyway.</p>
      <dl class="kv" style="margin:18px 0 0"><dt>Microsoft Flight Simulator 2020 / 2024</dt><dd>SimConnect</dd><dt>X-Plane 12</dt><dd>built-in UDP data output</dd></dl>
    </div></div>
    <div class="card"><header>How a flight works</header><div class="body"><ol class="steps">
      <li><b>Bid</b> on a flight here (Schedules or Dispatcher).</li>
      <li><b>Start TropoCARS</b> and sign in with your Tropo account. It shows your next bid.</li>
      <li><b>Start Flight</b> once your simulator is running, then fly. The clock starts when you release the parking brake for pushback and stops when you shut down all engines after landing. It records the flight time and the landing rate at touchdown, and nothing else: it does not check the aircraft or the route.</li>
      <li><b>End Flight</b> after you land and shut down. The flight is filed to your logbook, you are paid for the time flown, and you now sit at the arrival airport.</li>
    </ol></div></div>
  </div>`);

/* ---------- landing page (signed out) ---------- */

const LAND_STEPS = [
  ["Pick your first airline", "It is free, and so is your first type rating. Start at a regional, or at a small airline that flies the A320 or 737."],
  ["Bid on a real flight", "Choose from your airline's real-world schedule, or build your own leg in the Dispatcher."],
  ["Fly it in your simulator", "Run TropoCARS next to Microsoft Flight Simulator or X-Plane 12. It records your flight time and your landing."],
  ["Land, get paid, move up", "The flight goes in your logbook and the pay lands in your balance. Spend it on the next airline."],
];
const LAND_FEATURES = [
  ["cal", "Real schedules, worldwide", () => `Fly real flight numbers for ${AIRLINES.length.toLocaleString("en-US")} airlines across ${Object.keys(AIRPORTS).length.toLocaleString("en-US")} airports. A flight missing? Add it from a FlightAware link.`],
  ["coin", "Pay that grows with you", () => `Regional pilots start at $${PAY_GROUPS[0].start} an hour. Every 10 hours on an aircraft group adds a raise, and bigger aircraft pay more.`],
  ["bag", "Buy your way up", () => "Each airline you buy opens its whole schedule and its fleet. Pick a crew base, then go where the flying takes you."],
  ["star", "Your airline trains you", () => "A new type rating costs you nothing up front. The airline pays for it, and you fly the training bond off at that airline."],
  ["send", "Flow-up, like the real thing", () => `Fly ${FLOW_HOURS} hours for a regional and its mainline partner is yours free, or half price when it flies for several.`],
  ["down", "TropoCARS", () => "A small Windows app that follows your flight, shows you on the live map and files the flight when you land at your destination."],
  ["list", "Stock market", () => "Buy shares in the airlines. Prices move with how much Tropo pilots fly them."],
  ["users", "Friends and wagers", () => "Add friends, send them money, and bet on who flies more."],
  ["globe", "Live map and leaderboard", () => "See who is in the air right now, and where you rank on hours, flights and landing rate."],
];
const landIcon = k => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;
const landCta = (cls = "") => `<div class="land-cta ${cls}">
  <a class="btn pri lg" href="#/signin" data-act="auth-mode" data-m="new">Create your account</a>
  <a class="btn ghost lg" href="#/signin" data-act="auth-mode" data-m="in">Sign in</a></div>`;

view.landing = () => `<div class="land">
  <section class="land-hero">
    <svg class="land-sky" viewBox="0 0 1200 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="landArc" x1="0" x2="1"><stop offset="0" stop-color="#ffa24a" stop-opacity="0"/><stop offset=".25" stop-color="#ffa24a"/><stop offset="1" stop-color="#ffd9a8"/></linearGradient>
        <radialGradient id="landSun" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ffa24a" stop-opacity=".55"/><stop offset="1" stop-color="#ffa24a" stop-opacity="0"/></radialGradient>
      </defs>
      <circle cx="1010" cy="120" r="210" fill="url(#landSun)"/>
      <g class="land-strata">${[0, 1, 2, 3, 4].map(i => `<path d="M-40 ${300 + i * 26} C 260 ${276 + i * 26}, 520 ${326 + i * 26}, 800 ${296 + i * 26} S 1140 ${286 + i * 26}, 1260 ${306 + i * 26}"/>`).join("")}</g>
      <path id="landPath" class="land-arc" d="M600 404 C 800 400, 860 190, 1010 120" pathLength="1">
        <animate attributeName="stroke-dashoffset" dur="8s" repeatCount="indefinite" values="1;0;0" keyTimes="0;.8;1" calcMode="spline" keySplines=".4 0 .3 1;0 0 1 1"/>
        <animate attributeName="opacity" dur="8s" repeatCount="indefinite" values="1;1;0" keyTimes="0;.88;1"/></path>
      <path class="land-plane" d="M-13 0 L4 -3.200 L15 0 L4 3.200 Z M-1 -2 L-7 -13 L-3 -13 L6 -2.500 Z M-1 2 L-7 13 L-3 13 L6 2.500 Z M-12 -1 L-16 -6 L-13.500 -6 L-8 -1 Z M-12 1 L-16 6 L-13.500 6 L-8 1 Z">
        <animateMotion dur="8s" repeatCount="indefinite" rotate="auto" path="M600 404 C 800 400, 860 190, 1010 120" keyPoints="0;1;1" keyTimes="0;.8;1" calcMode="spline" keySplines=".4 0 .3 1;0 0 1 1"/>
        <animate attributeName="opacity" dur="8s" repeatCount="indefinite" values="1;1;0" keyTimes="0;.88;1"/></path>
    </svg>
    <div class="land-hero-in">
      <p class="land-eyebrow">Tropo Virtual Airline</p>
      <h1>Every flight you fly<br><span>builds a career.</span></h1>
      <p class="land-lead">Tropo is a career-mode virtual airline for flight simulator pilots. Start at a regional on $${PAY_GROUPS[0].start} an hour, fly real-world schedules in your own sim, and work your way up to the airlines and aircraft you actually want to fly.</p>
      ${landCta()}
      <p class="land-note">Free to play. Every dollar here is in-game money. Tropo has its own accounts and does not use your VATSIM login.</p>
    </div>
  </section>

  <section class="land-stats" aria-label="Tropo in numbers">
    <div><b>${AIRLINES.length.toLocaleString("en-US")}</b><span>airlines to fly for</span></div>
    <div><b>${Object.keys(AIRPORTS).length.toLocaleString("en-US")}</b><span>airports worldwide</span></div>
    <div><b id="landPilots">$${PAY_GROUPS[0].start}</b><span id="landPilotsLbl">an hour to start</span></div>
    <div><b id="landLive">Free</b><span id="landLiveLbl">first airline and type rating</span></div>
  </section>

  <section class="land-sec">
    <h2>Why Tropo</h2>
    <p class="land-p">Flying for the sake of flying gets old. Tropo gives each leg a reason: the hours count, the pay adds up, and what you fly next is something you earned. It is built so the regional-jet stage is short, and so a widebody does not buy you everything overnight.</p>
  </section>

  <section class="land-sec">
    <h2>How it works</h2>
    <ol class="land-steps">${LAND_STEPS.map(([t, d], i) => `<li><span class="n">${i + 1}</span><h3>${t}</h3><p>${d}</p></li>`).join("")}</ol>
  </section>

  <section class="land-sec">
    <h2>What you can do</h2>
    <div class="land-grid">${LAND_FEATURES.map(([ico, t, d]) => `<article>${landIcon(ico)}<h3>${t}</h3><p>${d()}</p></article>`).join("")}</div>
  </section>

  <section class="land-end">
    <h2>Ready for your first leg?</h2>
    <p>Create an account, pick an airline, and you can be flying in a few minutes.</p>
    ${landCta("center")}
  </section>
  <footer class="land-foot">Part of <a href="../index.html">VATFLOW</a>. For flight simulation only.</footer>
</div>`;
/** The landing page's last two figures turn into live numbers once there are pilots, and flights in the air. */
function fillLanding() {
  const set = (id, n, label) => { const el = document.getElementById(id); if (el && n > 0) { el.textContent = n.toLocaleString("en-US"); document.getElementById(id + "Lbl").textContent = label; } };
  set("landPilots", others.list.length, others.list.length === 1 ? "pilot flying a career" : "pilots flying careers");
  set("landLive", live.flights.length, "in the air right now");
}
view.landing.after = () => { fillLanding(); loadPilots(); };

/* ---------- account (Tropo's own sign-in, not VATSIM) ---------- */

const field = (label, name, type, extra = "") => `<label class="f" for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" required ${extra}>`;
const formMsg = key => (ui.msg?.[key]?.text ? `<p class="form-msg ${ui.msg[key].ok ? "ok" : ""}" role="alert">${esc(ui.msg[key].text)}</p>` : "");

view.signin = () => {
  if (Auth.getPilot()) return view.account();
  if (ui.authMode === "forgot") {
    return page("Forgot your password?", "", `
      <div class="card narrow"><form class="body" data-form="forgot">
        ${field("Email", "email", "email", 'maxlength="254" autocomplete="email"')}
        <p class="hint">We email a link to choose a new password. It works once, for one hour.</p>
        ${formMsg("forgot")}
        <div class="row" style="margin-top:8px;gap:10px"><button class="btn pri" type="submit">Send the link</button><button type="button" class="btn ghost" data-act="auth-mode" data-m="in">Back to sign in</button></div>
      </form></div>`);
  }
  const isNew = ui.authMode === "new";
  const tab = (m, label) => `<button type="button" class="btn sm ${isNew === (m === "new") ? "pri" : ""}" data-act="auth-mode" data-m="${m}">${label}</button>`;
  return page(isNew ? "Create your Tropo account" : "Sign in to Tropo", "Tropo has its own accounts. It does not use your VATSIM login.", `
    <div class="card narrow"><header><span class="acts">${tab("in", "Sign in")}${tab("new", "Create account")}</span></header>
      <form class="body" data-form="${isNew ? "register" : "login"}">
        ${isNew ? field("Pilot name", "name", "text", 'minlength="2" maxlength="40" autocomplete="nickname" placeholder="Shown on the leaderboard"') : ""}
        ${field("Email", "email", "email", 'maxlength="254" autocomplete="email"')}
        ${field("Password", "password", "password", isNew ? 'minlength="8" maxlength="200" autocomplete="new-password"' : 'autocomplete="current-password"')}
        ${isNew ? '<p class="hint">At least 8 characters.</p>' : '<p class="hint"><button type="button" class="linkish" data-act="auth-mode" data-m="forgot">Forgot your password?</button></p>'}
        ${formMsg("auth")}
        <button class="btn pri" type="submit" style="margin-top:16px">${isNew ? "Create account" : "Sign in"}</button>
      </form></div>`);
};

view.account = () => {
  const p = Auth.getPilot();
  if (!p) return view.signin();
  return page("Account", `Signed in as <b>${esc(p.email)}</b>`, `
    <div class="grid g2" style="align-items:start">
      <div class="card"><header>Pilot name</header><form class="body" data-form="rename">
        ${field("Name", "name", "text", `minlength="2" maxlength="40" value="${esc(p.name)}"`)}${formMsg("rename")}
        <button class="btn pri" type="submit" style="margin-top:16px">Save name</button></form></div>
      <div class="card"><header>Change password</header><form class="body" data-form="password">
        ${field("Current password", "current", "password", 'autocomplete="current-password"')}
        ${field("New password", "next", "password", 'minlength="8" maxlength="200" autocomplete="new-password"')}${formMsg("password")}
        <p class="hint">Changing it signs you out on every other device.</p>
        <button class="btn pri" type="submit" style="margin-top:8px">Change password</button></form></div>
      <div class="card"><header>Sign out</header><div class="body"><button class="btn" data-act="signout">Sign out of this browser</button></div></div>
      <div class="card"><header>Delete account</header><form class="body" data-form="delete">
        <p class="hint" style="margin-top:0">Removes your Tropo account from the server. This can't be undone.</p>
        ${field("Password", "password", "password", 'autocomplete="current-password"')}${formMsg("delete")}
        <button class="btn danger" type="submit" style="margin-top:16px">Delete my account</button></form></div>
    </div>`);
};


/* ---------- ranks ---------- */

const rankTag = hours => { const r = rankOf(hours); return `<span class="tag teal" title="${r.next ? `${r.left} hours to ${r.next.name}` : "The top rank"}">${r.name}</span>`; };
const viewName = () => location.hash.replace(/^#\/?/, "").split("/")[0] || "dashboard";

/* ---------- events: the week's airport, group flights, the landing competition (hub /tropo/event) ---------- */

const evt = { at: 0, data: null };
async function loadEvent() {
  if (Date.now() - evt.at < 60000) return;
  evt.at = Date.now();
  const r = await Auth.api("GET", "event");
  if (!r.ok || r.off) return;
  const first = JSON.stringify(evt.data) !== JSON.stringify(r);
  evt.data = r;
  if (first && ["dashboard", "events"].includes(viewName())) render();
}
const timeLeft = ms => { const h = Math.max(0, Math.floor(ms / 3600000)); return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h`; };
/** Dashboard: this week's airport, when the hub has told us. */
function eventCard() {
  const e = evt.data?.event;
  if (!e) return "";
  return `<div class="card" style="margin-top:16px"><div class="body row"><div><b>This week's airport: ${apt(e.airport)} <span class="muted city" style="font-weight:400">${aptCity(e.airport)}</span></b>
    <div class="muted" style="font-size:12px">A flight that leaves from it or lands at it pays ${e.pct}% more, not taxed. ${timeLeft(e.to - Date.now())} left.</div></div>
    <span class="sp"><a class="btn sm" href="#/events">Events</a></span></div></div>`;
}
view.events = () => {
  const d = evt.data;
  if (!d) return page("Events", "", `<div class="card"><div class="empty">${evt.at ? "There are no events right now." : "Loading&hellip;"}</div></div>`);
  const e = d.event, l = d.landing, mine = pilotName();
  const monthName = m => `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
  const flies = Object.keys(st.owned).filter(c => AL[c]?.hubs.includes(e.airport));
  return page("Events", "Bonuses every pilot can earn. All of them are paid when TropoCARS files the flight.", `
    <div class="grid g2" style="align-items:start">
      <div class="card"><header>This week's airport<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${timeLeft(e.to - Date.now())} left</span></header><div class="body">
        <div style="font-size:22px;font-weight:700">${apt(e.airport)} <span class="muted city" style="font-size:14px;font-weight:400">${aptTitle(e.airport)}</span></div>
        <p class="hint">Any flight that leaves from ${esc(e.airport)} or lands there pays <b>${e.pct}% more flight pay</b>, not taxed. A new airport is picked every Monday at 0000Z.</p>
        ${flies.length ? `<p class="hint">It is a hub of ${flies.map(c => `<a href="#/airline/${c}" style="color:var(--dawn)">${esc(AL[c].name)}</a>`).join(", ")}, which you own.</p>` : ""}
        <a class="btn sm" href="#/dispatcher">Plan a trip</a></div></div>
      <div class="card"><header>Group flights</header><div class="body">
        <p class="hint" style="margin-top:0">Fly the same route as a <a href="#/friends" style="color:var(--dawn)">friend</a>: when you both file a flight between the same two airports within ${d.group.minutes} minutes of each other, you each get <b>${d.group.pct}% of your own flight pay</b> on top, not taxed.</p>
        <p class="hint">Any airline and aircraft will do. A flight counts for one group only.</p></div></div>
    </div>
    <div class="card" style="margin-top:16px"><header>Landing competition: ${apt(l.airport)} <span class="muted city" style="font-weight:400">${aptCity(l.airport)}</span><span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${monthName(l.month)}</span></header>
      <div class="body" style="padding-bottom:0"><p class="hint" style="margin-top:0">Land at ${esc(l.airport)} this month. Your softest landing there counts. When the month ends the three softest are paid ${l.prizes.map(p => fmtMoney(p)).join(", ")}.</p></div>
      ${table([
        { h: "#", cell: r => `<span class="mono">${l.board.indexOf(r) + 1}</span>` },
        { h: "Pilot", cell: r => esc(r.name) + (r.name === mine ? ' <span class="tag warn">YOU</span>' : "") },
        { h: "Landing", cls: "r", cell: r => `${r.rate} fpm` }, { h: "Flight", cell: r => `<span class="code">${esc(r.flight)}</span>` },
        { h: "Prize", cls: "r", cell: r => (l.prizes[l.board.indexOf(r)] ? fmtMoney(l.prizes[l.board.indexOf(r)]) : "") },
        { h: "Flown", cls: "r", cell: r => timeAgo(r.ts) },
      ], l.board, { rowCls: r => (r.name === mine ? "next" : ""), empty: `Nobody has landed at ${esc(l.airport)} this month yet.` })}</div>
    ${l.last?.winners?.length ? `<div class="card" style="margin-top:16px"><header>Last month: ${apt(l.last.airport)}<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${monthName(l.last.month)}</span></header>${table([
        { h: "#", cell: r => `<span class="mono">${l.last.winners.indexOf(r) + 1}</span>` }, { h: "Pilot", cell: r => esc(r.name) },
        { h: "Landing", cls: "r", cell: r => `${r.rate} fpm` }, { h: "Prize", cls: "r", cell: r => `<span class="pos mono">${fmtMoney(r.prize)}</span>` },
      ], l.last.winners)}</div>` : ""}`);
};
view.events.after = loadEvent;

/* ---------- one flight: its path, altitude and speed, and what it paid ---------- */

const flightTracks = {};   // flight id -> {pts} when loaded, false when there is none, null while loading
const flightExtras = f => (Number(f.bonus) || 0) + (Number(f.event) || 0) + (Number(f.groupBonus) || 0);
const flightLink = f => `<a href="#/flight/${esc(f.id)}" title="Flight details" style="text-decoration:none">${flightCell(f)}</a>`
  + (f.premium > 1 ? ` <span class="tag warn" title="Premium trip">${Math.round(f.premium * 100)}%</span>` : "")
  + (f.event > 0 ? ' <span class="tag teal" title="Event airport bonus">Event</span>' : "") + (f.group ? ` <span class="tag teal" title="Group flight with ${esc(f.group)}">Group</span>` : "");
view.flight = id => {
  const f = st.flights.find(x => x.id === id), back = '<a href="#/logbook" style="color:var(--dawn)">Back to the Logbook</a>';
  if (!f) return page("Flight not found", back, '<div class="card"><div class="empty">That flight is not in your logbook.</div></div>');
  const t = flightTracks[id], ts = t ? trackStats(t.pts) : null;
  const lines = [[f.premium > 1 ? `Flight pay (premium trip, ${Math.round(f.premium * 100)}%)` : "Flight pay", f.pay, "Taxed with the day's flight pay"], ["Flight bonus", f.bonus, "Not taxed"],
    ["Event airport bonus", f.event, "Not taxed"], [f.group ? `Group flight with ${f.group}` : "Group flight", f.groupBonus, "Not taxed"]].filter(([, v]) => v > 0);
  const total = Math.round(lines.reduce((n, [, v]) => n + v, 0) * 100) / 100;
  const when = f.ts ? `${new Date(f.ts).toISOString().slice(0, 16).replace("T", " ")}Z` : "";
  const noTrack = f.track ? (t === false ? "The path of this flight could not be loaded." : "Loading the path&hellip;") : "No path was recorded for this flight: the map shows the direct route. Flights filed from now on keep theirs.";
  return page(`${flightCell(f)} ${apt(f.dep)} &rarr; ${apt(f.arr)}`, `${esc(AL[f.airline]?.name || f.airline)} &middot; ${acName(f.type)} &middot; ${when} &middot; ${back}`, `
    <div class="stats">
      <div class="stat"><b>${fmtDuration(f.minutes)}</b><span>Flight time</span></div>
      <div class="stat"><b>${Number(ts?.nm ?? f.distNm).toLocaleString("en-US")}</b><span>${ts ? "Miles flown" : "Nautical miles"}</span></div>
      <div class="stat"><b>${f.landingRate}</b><span>Landing rate, fpm</span></div>
      <div class="stat"><b>${ts ? `FL${String(Math.round(ts.cruiseAlt / 100)).padStart(3, "0")}` : "-"}</b><span>Cruise</span></div>
      <div class="stat"><b>${ts ? ts.maxGs : "-"}</b><span>Top ground speed, kt</span></div>
      <div class="stat hl"><b>${fmtMoney(total)}</b><span>Paid</span></div>
    </div>
    <div class="card" style="margin-top:16px"><div class="map" id="map" role="img" aria-label="Map of the flight from ${esc(f.dep)} to ${esc(f.arr)}"></div>
      ${t ? "" : `<div class="body" style="padding-top:10px"><p class="hint" style="margin:0">${noTrack}</p></div>`}</div>
    ${t ? `<div class="card" style="margin-top:16px"><header>Altitude and speed<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px"><span style="color:var(--teal)">&#9632;</span> Altitude &nbsp; <span style="color:var(--dawn)">&#9632;</span> Ground speed</span></header>
      <div class="body"><div id="trackChart"></div></div></div>` : ""}
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Pay</header>${table([
        { h: "", cell: r => esc(r[0]) }, { h: "", cell: r => `<span class="muted" style="font-size:12px">${r[2]}</span>` },
        { h: "Amount", cls: "r", cell: r => `<span class="pos mono">${fmtMoney(r[1])}</span>` },
      ], lines, { empty: "This flight paid nothing." })}</div>
      <div class="card"><header>Details</header><div class="body"><dl class="kv" style="margin:0">
        <dt>Route</dt><dd>${esc(f.dep)} ${aptCity(f.dep)} &rarr; ${esc(f.arr)} ${aptCity(f.arr)}</dd>
        <dt>Planned distance</dt><dd>${Number(f.distNm).toLocaleString("en-US")} nm</dd>
        <dt>Status</dt><dd>${f.voided ? "Voided by an admin" : esc(f.status)}${f.divert ? `, diverted from ${esc(f.planned || "")}` : ""}</dd>
        ${f.sim ? `<dt>Simulator</dt><dd>${esc(f.sim)}</dd>` : ""}
        ${ts ? `<dt>Highest altitude</dt><dd>${ts.maxAlt.toLocaleString("en-US")} ft</dd><dt>Track</dt><dd>${ts.points} points over ${fmtDuration(Math.round(ts.seconds / 60))}</dd>` : ""}
      </dl></div></div>
    </div>`);
};
view.flight.after = id => {
  const f = st.flights.find(x => x.id === id), me = Auth.getPilot();
  if (!f) return;
  if (f.track && me && flightTracks[id] === undefined) {
    flightTracks[id] = null;
    Auth.api("GET", `track/${encodeURIComponent(me.id)}/${encodeURIComponent(id)}`).then(r => {
      flightTracks[id] = r.ok && Array.isArray(r.pts) && trackStats(r.pts) ? { pts: r.pts } : false;
      if (location.hash === `#/flight/${id}`) render();
    });
  }
  const m = makeMap("map"), t = flightTracks[id];
  if (!m) return;
  if (!t) { drawRoutes(m, [f]); return; }
  const path = t.pts.map(p => [p[1], p[2]]);
  // A track that crosses the date line is drawn the short way round.
  for (let i = 1; i < path.length; i++) { const d = path[i][1] - path[i - 1][1]; if (d > 180) path[i][1] -= 360; else if (d < -180) path[i][1] += 360; }
  L.polyline(path, { color: "#3ecfb2", weight: 2.4, opacity: 0.9 }).addTo(m);
  for (const [icao, at] of [[f.dep, path[0]], [f.arr, path[path.length - 1]]]) {
    const A = AIRPORTS[icao];
    L.circleMarker(at, { radius: 5, color: "#ffa24a", weight: 1, fillColor: "#ffa24a", fillOpacity: 0.9 }).bindTooltip(`${icao} ${A?.name || ""}`).addTo(m);
  }
  m.fitBounds(path, { padding: [30, 30], maxZoom: 9, animate: false });
  drawTrackChart($("#trackChart"), t.pts);
};
/** Altitude (filled) and ground speed (line) against time, as SVG. */
function drawTrackChart(box, pts) {
  if (!box || pts.length < 2) return;
  const W = Math.max(280, box.clientWidth), H = 220, M = { t: 12, r: 46, b: 24, l: 46 }, pw = W - M.l - M.r, ph = H - M.t - M.b;
  const t0 = pts[0][0], span = Math.max(1, pts[pts.length - 1][0] - t0);
  const altTop = Math.max(5000, Math.ceil(Math.max(...pts.map(p => p[3])) / 10000) * 10000), gsTop = Math.max(100, Math.ceil(Math.max(...pts.map(p => p[4])) / 100) * 100);
  const x = s => M.l + ((s - t0) / span) * pw, ya = a => M.t + (1 - Math.max(0, a) / altTop) * ph, yg = g => M.t + (1 - g / gsTop) * ph;
  const alt = pts.map(p => `${x(p[0]).toFixed(1)},${ya(p[3]).toFixed(1)}`).join(" "), gs = pts.map(p => `${x(p[0]).toFixed(1)},${yg(p[4]).toFixed(1)}`).join(" ");
  const grid = [0, 0.25, 0.5, 0.75, 1].map(k => {
    const y = M.t + (1 - k) * ph;
    return `<line x1="${M.l}" x2="${W - M.r}" y1="${y}" y2="${y}" stroke="#242d32"/>
      <text x="${M.l - 6}" y="${y + 4}" text-anchor="end" fill="#3ecfb2">${k === 0 ? "0" : `FL${Math.round(altTop * k / 100)}`}</text>
      <text x="${W - M.r + 6}" y="${y + 4}" fill="#ffa24a">${Math.round(gsTop * k)}</text>`;
  }).join("");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(k => `<text x="${M.l + k * pw}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === 1 ? "end" : "middle"}" fill="#8b9aa2">${fmtDuration(Math.round(span * k / 60))}</text>`).join("");
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Altitude and ground speed over the flight" style="font:11px var(--mono);display:block">
    ${grid}${ticks}
    <polygon points="${x(t0).toFixed(1)},${M.t + ph} ${alt} ${x(t0 + span).toFixed(1)},${M.t + ph}" fill="#3ecfb2" fill-opacity="0.16"/>
    <polyline points="${alt}" fill="none" stroke="#3ecfb2" stroke-width="1.8"/>
    <polyline points="${gs}" fill="none" stroke="#ffa24a" stroke-width="1.4"/></svg>`;
}

/* ---------- who flies for an airline (hub /tropo/airline/CODE) ---------- */

const crew = {};   // code -> {at, data}
function loadCrew(code) {
  if (crew[code] && Date.now() - crew[code].at < 60000) return;
  crew[code] = { at: Date.now(), data: crew[code]?.data || null };
  Auth.api("GET", `airline/${code}`).then(r => {
    if (!r.ok) return;
    const fresh = JSON.stringify(crew[code].data) !== JSON.stringify(r);
    crew[code].data = r;
    if (fresh && location.hash === `#/airline/${code}`) render();
  });
}
function crewCard(code) {
  const c = crew[code]?.data, me = pilotName();
  if (!c) return "";
  return `<div class="grid g2" style="margin-top:16px;align-items:start">
    <div class="card"><header>Pilots<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">${c.owners} ${c.owners === 1 ? "pilot owns" : "pilots own"} this airline</span></header>${table([
      { h: "#", cell: p => `<span class="mono">${c.pilots.indexOf(p) + 1}</span>` },
      { h: "Pilot", cell: p => esc(p.name) + (p.name === me ? ' <span class="tag warn">YOU</span>' : "") },
      { h: "Flights", cls: "r", cell: p => p.flights }, { h: "Hours here", cls: "r", cell: p => p.hours.toFixed(1) },
    ], c.pilots, { rowCls: p => (p.name === me ? "next" : ""), empty: `Nobody has flown for ${esc(AL[code].name)} yet. Be the first.` })}</div>
    <div class="card"><header>Latest flights</header>${table([
      { h: "Flight", cell: f => `<span class="code">${esc(f.flight)}</span>` }, { h: "Pilot", cell: f => esc(f.pilot) },
      { h: "Route", cell: f => `${apt(f.dep)} &rarr; ${apt(f.arr)}` }, { h: "Aircraft", cell: f => acName(f.type) },
      { h: "Landing", cls: "r", cell: f => `${f.landingRate} fpm` }, { h: "Flown", cls: "r", cell: f => timeAgo(f.ts) },
    ], c.recent, { empty: "No flights yet." })}</div></div>`;
}

/* ---------- admin (hub /tropo/admin, for the accounts in the hub's TROPO_ADMINS) ---------- */

const isAdmin = () => !!Auth.getPilot()?.admin;
const adm = { at: 0, pilots: null, status: null, audit: [], one: {}, links: {} };
async function loadAdmin(force) {
  if (!isAdmin() || (!force && Date.now() - adm.at < 20000)) return;
  adm.at = Date.now();
  const [p, a] = await Promise.all([Auth.api("GET", "admin/pilots"), Auth.api("GET", "admin/audit")]);
  if (p.ok) { adm.pilots = p.pilots; adm.status = p.info; }
  if (a.ok) adm.audit = a.audit;
  if (viewName() === "admin") render();
}
async function loadAdminPilot(id, force) {
  if (!isAdmin() || (!force && adm.one[id])) return;
  const r = await Auth.api("GET", `admin/pilot?id=${encodeURIComponent(id)}`);
  adm.one[id] = r.ok ? r : { missing: true };
  if (location.hash === `#/admin/${id}`) render();
}
view.admin = id => {
  if (!isAdmin()) return page("Admin", "", '<div class="card"><div class="empty">This page is for Tropo admins.</div></div>');
  if (id) return adminPilot(id);
  if (!adm.pilots) return page("Admin", "", '<div class="card"><div class="empty">Loading&hellip;</div></div>');
  const s = adm.status, f = ui.adm ||= {}, q = String(f.q || "").trim().toLowerCase();
  const rows = adm.pilots.filter(p => !q || p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
  const KIND = { refused: ["Refused", "warn"], large: ["Large", "warn"], balance: ["Balance", "warn"], admin: ["Admin", "teal"] };
  return page("Admin", `${adm.pilots.length} accounts &middot; TropoCARS ${esc(s.carsMin)} or later &middot; password reset by email is ${s.mail ? "on" : "<b>not set up</b>: make a reset link on a pilot's page"}`, `
    <div class="split">
      <div class="card"><header>This week's event</header><form class="body" data-form="admEvent">
        <p class="hint" style="margin-top:0">Now: <b>${esc(s.event.airport)}</b> at ${s.event.pct}%${s.event.set ? ", set by an admin" : ", the usual pick"}.</p>
        <label class="f" for="f-airport">Airport (ICAO)</label><input id="f-airport" name="airport" type="text" maxlength="4" placeholder="Leave empty for the usual pick">
        <label class="f" for="f-pct">Bonus %</label><input id="f-pct" name="pct" type="number" min="5" max="100" value="${s.event.pct}">
        ${formMsg("admEvent")}<button class="btn pri" type="submit" style="margin-top:16px">Set for this week</button></form></div>
      <div class="card"><header>Pilots<span class="sp"></span><input type="text" data-f="adm.q" value="${esc(f.q || "")}" placeholder="Name or email" style="width:200px"></header>${table([
        { h: "Pilot", cell: p => `<a href="#/admin/${esc(p.id)}" style="color:var(--dawn)">${esc(p.name)}</a>` }, { h: "Email", cell: p => esc(p.email) },
        { h: "Balance", cls: "r", cell: p => (p.career ? fmtMoney(p.balance) : "-") }, { h: "Flights", cls: "r", cell: p => p.flights },
        { h: "Hours", cls: "r", cell: p => p.hours.toFixed(1) }, { h: "Airlines", cls: "r", cell: p => p.airlines }, { h: "At", cell: p => esc(p.location || "-") },
        { h: "Last sign-in", cls: "r", cell: p => timeAgo(Date.parse(p.lastLogin)) },
      ], rows, { empty: "No pilot matches." })}</div>
    </div>
    <div class="card" style="margin-top:16px"><header>Audit log<span class="sp"></span><span class="muted" style="font-weight:400;font-size:12px">What admins did, and career saves the server refused or found unusual</span></header>${table([
      { h: "When", cell: a => timeAgo(a.ts) }, { h: "", cell: a => `<span class="tag ${(KIND[a.kind] || ["", ""])[1]}">${(KIND[a.kind] || [esc(a.kind)])[0]}</span>` },
      { h: "Who", cell: a => (a.pilot && adm.pilots.some(p => p.id === a.pilot) ? `<a href="#/admin/${esc(a.pilot)}" style="color:var(--dawn)">${esc(a.name)}</a>` : esc(a.name)) },
      { h: "What", cell: a => `<span style="white-space:normal">${esc(a.text)}</span>` },
    ], adm.audit.slice(0, 100), { empty: "Nothing yet." })}</div>`);
};
view.admin.after = id => { if (id) loadAdminPilot(id); else loadAdmin(); };
function adminPilot(id) {
  const back = '<a href="#/admin" style="color:var(--dawn)">Back to Admin</a>', d = adm.one[id];
  if (!d || d.missing) return page("Pilot", back, `<div class="card"><div class="empty">${d ? "No such pilot." : "Loading&hellip;"}</div></div>`);
  const p = d.pilot, c = d.career, link = adm.links[id];
  return page(esc(p.name), `${esc(p.email)} &middot; joined ${timeAgo(Date.parse(p.created))} &middot; ${back}`, `
    <div class="stats">
      <div class="stat hl"><b>${c ? fmtMoney(c.balance) : "-"}</b><span>Balance</span></div><div class="stat"><b>${p.flights}</b><span>Flights</span></div>
      <div class="stat"><b>${p.hours.toFixed(1)}</b><span>Hours</span></div><div class="stat"><b>${p.airlines}</b><span>Airlines</span></div>
      <div class="stat"><b>${esc(p.location || "-")}</b><span>Current airport</span></div><div class="stat"><b>${c ? c.ratings.length : 0}</b><span>Ratings</span></div>
    </div>
    <div class="grid g2" style="margin-top:16px;align-items:start">
      <div class="card"><header>Adjust balance</header>${c ? `<form class="body" data-form="admBalance"><input type="hidden" name="id" value="${esc(id)}">
        <label class="f" for="f-amt">Amount ($, negative takes money away)</label><input id="f-amt" name="amt" type="number" step="0.01" required>
        <label class="f" for="f-reason">Reason (the pilot sees it)</label><input id="f-reason" name="reason" type="text" maxlength="80" required>
        ${formMsg("admBalance")}<button class="btn pri" type="submit" style="margin-top:16px">Apply</button></form>` : '<div class="empty">This pilot has not started a career.</div>'}</div>
      <div class="card"><header>Account</header><div class="body">
        <p class="hint" style="margin-top:0">A reset link lets the pilot choose a new password. It works once, for one hour. Send it to them yourself.</p>
        <button class="btn" data-act="adm-link" data-id="${esc(id)}">Make a password reset link</button>
        ${link ? `<input type="text" readonly value="${esc(link)}" aria-label="Password reset link" style="margin-top:10px" onfocus="this.select()">` : ""}
        <p class="hint" style="margin-top:18px">Deleting removes the account, its career, friends, shares and tracks. It cannot be undone.</p>
        <button class="btn danger" data-act="adm-delete" data-id="${esc(id)}" data-name="${esc(p.name)}">Delete this account</button></div></div>
    </div>
    ${c ? `<div class="card" style="margin-top:16px"><header>Latest flights</header>${table([
        { h: "Flight", cell: f => `<span class="code">${esc(f.flight)}</span>` }, { h: "Route", cell: f => `${apt(f.dep)} &rarr; ${apt(f.arr)}` }, { h: "Aircraft", cell: f => acName(f.type) },
        { h: "Time", cls: "r", cell: f => fmtDuration(f.minutes) }, { h: "Landing", cls: "r", cell: f => `${f.landingRate} fpm` },
        { h: "Paid", cls: "r", cell: f => fmtMoney((Number(f.pay) || 0) + flightExtras(f)) }, { h: "Flown", cls: "r", cell: f => timeAgo(f.ts) },
        { h: "", cls: "r", cell: f => (f.status === "Accepted" ? `<button class="btn sm danger" data-act="adm-void" data-id="${esc(id)}" data-flight="${esc(f.id)}" data-name="${esc(f.flight)}">Void</button>` : `<span class="tag warn">${f.voided ? "Voided" : esc(f.status)}</span>`) },
      ], c.flights, { empty: "No flights." })}</div>
    <div class="card" style="margin-top:16px"><header>Latest transactions</header>${table([
        { h: "When", cell: t => timeAgo(t.ts) }, { h: "What", cell: t => `<span style="white-space:normal">${esc(t.desc)}</span>` },
        { h: "Amount", cls: "r", cell: t => `<span class="mono ${t.amt < 0 ? "neg" : "pos"}">${fmtMoney(t.amt)}</span>` },
      ], c.tx, { empty: "No transactions." })}</div>` : ""}`);
}

/* ---------- forgot password ---------- */

view.reset = token => page("Choose a new password", "", `
  <div class="card narrow"><form class="body" data-form="reset"><input type="hidden" name="token" value="${esc(token || "")}">
    ${field("New password", "password", "password", 'minlength="8" maxlength="200" autocomplete="new-password"')}
    <p class="hint">At least 8 characters. Setting it signs you out on every other device.</p>
    ${formMsg("auth")}<button class="btn pri" type="submit" style="margin-top:8px">Set password and sign in</button></form></div>`);

/* ---------- shell ---------- */

const ICON = {
  home: "M3 11l9-8 9 8M5 10v10h14V10", book: "M5 4h13v16H5zM9 4v16", cal: "M4 6h16v14H4zM4 10h16M9 3v4M15 3v4",
  cup: "M7 4h10v5a5 5 0 01-10 0zM12 14v5M8 20h8", users: "M8 11a3 3 0 100-6 3 3 0 000 6zM2 20c0-3 3-5 6-5s6 2 6 5M17 11a3 3 0 100-6M22 20c0-2.500-2-4.300-4-4.800",
  globe: "M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18", flag: "M5 21V4h13l-3 4.500 3 4.500H5",
  star: "M12 3l2.700 5.800 6.300.800-4.600 4.300 1.200 6.200L12 17l-5.600 3.100 1.200-6.200L3 9.600l6.300-.800z", list: "M4 6h16M4 12h16M4 18h10",
  bag: "M5 8h14l-1 12H6zM9 8V6a3 3 0 016 0v2", send: "M4 4l16 8-16 8 3-8zM7 12h13", ticket: "M3 8h18v3a2 2 0 000 4v3H3v-3a2 2 0 000-4z",
  box: "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10", coin: "M12 21a9 9 0 100-18 9 9 0 000 18zM15 9.500c-.500-1-1.700-1.500-3-1.500-1.700 0-3 .800-3 2s1.300 1.800 3 2 3 .800 3 2-1.300 2-3 2c-1.300 0-2.500-.500-3-1.500M12 6v2M12 16v2",
  down: "M12 4v11M7 11l5 5 5-5M5 20h14", chat: "M4 5h16v11H9l-5 4z",
};
const NAV = [
  ["", [["dashboard", "Dashboard", "home"], ["logbook", "Logbook", "book"], ["schedules", "Schedules", "cal"], ["leaderboard", "Leaderboard", "cup"],
    ["community", "Community", "users"], ["friends", "Friends", "users"], ["map", "Live Map", "globe"], ["challenges", "Challenges", "flag"], ["events", "Events", "cup"], ["achievements", "Achievements", "star"]]],
  ["Career Mode", [["transactions", "Transactions", "list"], ["upgrades", "Career Upgrades", "bag"], ["dispatcher", "Dispatcher", "send"],
    ["airfare", "Purchase Airfare", "ticket"], ["assets", "Career Assets", "box"], ["stocks", "Stock Market", "list"], ["shop", "Pilot Shop", "star"], ["pay", "Pay Scales", "coin"]]],
  ["Resources", [["tracker", "TropoCARS", "down"]]],
];
// Pages that show the pilot's own career: before the first airline is picked, they lead to the start page.
const NEEDS_CAREER = new Set(["dashboard", "logbook", "schedules", "transactions", "dispatcher", "airfare", "assets", "shop"]);
const pilotName = () => Auth.getPilot()?.name || "";
// A visitor who is not signed in sees the landing page and the sign-in page, nothing else. While a saved
// sign-in is still being restored, they are not treated as a visitor (no flash of the landing page).
let authChecked = false;
const guest = () => !Auth.getPilot() && (authChecked || !Auth.hasToken());

function renderShell(cur) {
  const on = cur === "airline" ? "upgrades" : cur === "stock" ? "stocks" : cur === "brief" ? "schedules" : cur === "flight" ? "logbook" : cur, locked = id => !started() && NEEDS_CAREER.has(id);
  const nav = isAdmin() ? [...NAV, ["Admin", [["admin", "Admin", "list"]]]] : NAV;
  $("#side").innerHTML = nav.map(([title, items]) => (title ? `<h4>${title}</h4>` : "") + items.map(([id, label, ico]) =>
    `<a href="#/${id}" class="${id === on ? "on" : ""} ${locked(id) ? "locked" : ""}" ${locked(id) ? 'title="Pick your first airline to open this page"' : ""}><svg viewBox="0 0 24 24"><path d="${ICON[ico]}"/></svg>${label}${id === "map" ? `<span class="count" data-live ${live.flights.length ? "" : "hidden"}>${live.flights.length}</span>` : ""}</a>`).join("")).join("") +
    `<a href="../index.html"><svg viewBox="0 0 24 24"><path d="M10 6l-6 6 6 6M4 12h16"/></svg>VATFLOW</a>
     <div class="foot">Your career is saved to your Tropo account.<br><button data-act="reset-demo">Reset career</button></div>`;
  $("#chipPilot").textContent = pilotName();
  $("#chipApt").textContent = st.location || "No base";
  $("#chipBal").textContent = fmtMoney(st.balance);
  $("#authBtn").textContent = Auth.getPilot() ? "Account" : "Sign in";
}

function render() {
  if (!st) return;   // world data still loading
  dropMap();
  const out = guest();
  document.body.classList.toggle("guest", out);
  if (!out && !Auth.getPilot()) { $("#main").innerHTML = '<div class="wrap"><div class="empty">Loading Tropo&hellip;</div></div>'; return; }   // sign-in being restored
  if (out) {
    const signin = /^#\/signin/.test(location.hash), reset = /^#\/reset\/(.+)/.exec(location.hash);
    renderShell("");
    $("#main").innerHTML = reset ? view.reset(reset[1]) : signin ? view.signin() : view.landing();
    if (!signin && !reset) view.landing.after();
    return;
  }
  const [name = "dashboard", arg] = location.hash.replace(/^#\/?/, "").split("/");
  // Until the pilot has a first airline, the pages that need a career give way to the start page.
  const want = view[name] && name !== "start" ? name : "dashboard";   // #/start itself is the dashboard's gate
  const v = !started() && NEEDS_CAREER.has(want) ? "start" : want;
  renderShell(v);
  $("#main").innerHTML = view[v](arg);
  $("#side").classList.remove("open");
  view[v].after?.(arg);
}

/* ---------- actions ---------- */

const act = {
  // A column heading: sort by it, or flip the direction if it is already the sort.
  sort(d) {
    const v = ui[d.key], cur = v.sort;
    v.sort = { col: d.col, dir: cur?.col === d.col ? -cur.dir : 1 };
    if ("page" in v) v.page = 1;
  },
  // Bid on a route with several flight numbers: open (or close) the flight-number choice on that row.
  "bid-pick"(d) { ui.sched.pick = d.pair || null; },
  "bid-num"(d) { const id = $("#schedNum")?.value; if (id) act.bid({ ...d, id, type: $("#schedType")?.value }); },
  bid(d) {
    const f = ui.sched, s = [...IMPORTS, ...(legsCache[d.airline] || [])].find(x => x.id === d.id && x.airline === d.airline && x.dep === d.dep && x.arr === d.arr);
    if (!s || !owns(s.airline)) return;
    // An imported flight is flown on its real aircraft; any other on the aircraft chosen for the bid.
    const type = s.imp ? s.type : d.type;
    if (s.imp ? !rated(type) : !flyable(s.airline).includes(type) || !fitsRange(type, s.distNm)) return;
    st.bids.push({ id: s.id, flight: s.flight, airline: s.airline, dep: s.dep, arr: s.arr, distNm: s.distNm, type, minutes: blockMinutes(s.distNm, AIRCRAFT[type].kt), uid: `b${Date.now()}`, airlineName: AL[s.airline]?.name, typeName: AIRCRAFT[type].name });
    f.pick = null;
    toast(`${s.flight} ${s.dep}-${s.arr} added to your bids`);
  },
  claim(d) {
    const c = myChallenges().find(x => x.id === d.id);
    if (!c || !c.done || c.claimed) return;
    st.claims = { ...(st.claims || {}), [c.id]: Date.now() };
    charge(c.reward, `Challenge: ${c.title} (not taxed)`);
    toast(`${c.title}: ${fmtMoney(c.reward)} paid.`);
  },
  unbid(d) { releasePremium(st.bids.filter(b => b.uid === d.id)); st.bids = st.bids.filter(b => b.uid !== d.id); },
  "unbid-all"() { releasePremium(st.bids); st.bids = []; },
  "premium-take"(d) { takePremium(d.id); },
  gen() {
    const { g, airlines } = genSettings();
    const n = Math.round(+g.legs);
    const fail = error => { g.result = { error }; };
    if (!(n >= 1 && n <= GEN_MAX_LEGS)) return fail(`Number of legs: 1 to ${GEN_MAX_LEGS}.`);
    if (+g.min && +g.max && +g.min > +g.max) return fail("The minimum flight time is longer than the maximum.");
    const end = parseAirports(g.end, AIRPORTS, iataCodes());
    if (end.unknown.length) return fail(`${esc(end.unknown.join(", "))}: not an airport Tropo knows.`);
    const flights = genFlights();
    if (!flights) return fail("Schedules are still loading. Try again in a moment.");
    const bases = new Set(airlines.flatMap(c => st.owned[c]?.hubs || []));
    let start = g.start === "bids" ? st.bids[st.bids.length - 1]?.arr : st.location;
    if (g.start === "base") {
      // A crew base flights actually leave from, when there is one.
      const deps = new Set(flights.map(f => f.dep)), all = [...bases], live = all.filter(b => deps.has(b)), pick = live.length ? live : all;
      start = pick[Math.floor(Math.random() * pick.length)];
    }
    if (!start) return fail("You are not at an airport yet.");
    const r = generateItinerary(flights, { start, legs: n, conclude: end.airports, preferNew: !!g.newRoutes, flown: new Set(st.flights.map(f => `${f.dep}-${f.arr}`)), preferBases: !!g.bases, bases });
    if (r.legs) { g.result = { legs: r.legs }; return; }
    const what = n === 1 ? "flight" : `chain of ${n} flights`;
    fail(r.error === "start" ? `Nothing you can fly leaves ${esc(start)} with these settings. Try another starting point, more airlines or aircraft, or wider flight times.`
      : r.error === "conclude" ? `No ${what} from ${esc(start)} ends at ${esc(end.airports.join(" or "))} with these settings. Try more legs, or fewer limits.`
      : `No ${what} can be flown from ${esc(start)} with these settings. Try fewer legs, or fewer limits.`);
  },
  "gen-add"() {
    const legs = ui.gen?.result?.legs;
    if (!legs?.length) return;
    const taken = new Set(st.bids.map(b => b.id + b.dep));
    let added = 0;
    for (const s of legs) {
      if (taken.has(s.id + s.dep) || !owns(s.airline) || !rated(s.type)) continue;
      st.bids.push({ id: s.id, flight: s.flight, airline: s.airline, dep: s.dep, arr: s.arr, distNm: s.distNm, type: s.type, minutes: blockMinutes(s.distNm, AIRCRAFT[s.type].kt), uid: `b${Date.now()}${added}`, airlineName: AL[s.airline]?.name, typeName: AIRCRAFT[s.type].name });
      added++;
    }
    ui.gen.result = null;
    if (!added) return;
    toast(`${added} ${added === 1 ? "flight" : "flights"} added to your bids`);
    location.hash = "#/dashboard";
  },
  dispatch() {
    const d = ui.disp, nm = distNm(AIRPORTS[d.dep], AIRPORTS[d.arr]);
    const flight = `${d.airline}9${String(Math.round(nm) % 1000).padStart(3, "0")}`;
    st.bids.push({ id: flight, uid: `b${Date.now()}`, flight, airline: d.airline, dep: d.dep, arr: d.arr, type: d.type, distNm: Math.round(nm), minutes: blockMinutes(nm, AIRCRAFT[d.type].kt), airlineName: AL[d.airline]?.name, typeName: AIRCRAFT[d.type].name });
    toast(`${flight} added to your bids`);
    location.hash = "#/dashboard";
  },
  jump(d) {
    const to = AIRPORTS[d.to];
    if (!to || d.to === st.location) return;
    const fare = fareTo(distNm(AIRPORTS[st.location], to));
    if (fare > st.balance) return toast("Not enough balance for that fare.");
    if (fare) charge(-fare, `Airfare ${st.location}-${d.to}`);
    st.location = d.to;
    toast(fare ? `Flew to ${d.to} for ${fmtMoney(fare)}` : `You are now at ${d.to}`);
    // Leaving an aircraft at an outstation lists a premium trip on the hub once the career is saved.
    setTimeout(() => loadPremium(true), 4000);
  },
  "import-add"() {
    const fl = ui.imp;
    if (!fl || !importVerdict(fl).ok) return;
    ui.imp = null;
    Auth.api("POST", "schedule/import", { link: ui.impLink }).then(async r => {
      if (r.ok) { ui.impLink = ""; ui.sched.type = importVerdict(fl).type; ui.sched.airline = fl.airline; ui.sched.here = false; ui.sched.dep = fl.dep; ui.sched.arr = fl.arr; ui.sched.page = 1; }
      ui.msg = { import: { ok: r.ok, text: r.ok ? `${fl.flight} ${fl.dep}-${fl.arr} is on the ${AL[fl.airline].name} schedule until the next schedule update.` : r.error || "The flight could not be added. Try again." } };
      await loadImports();
      render();
    });
  },
  "start-pick"(d) { ui.start.code = d.code; },
  "start-back"() { ui.start.code = null; },
  "start-go"() {
    const f = ui.start, a = AL[f?.code];
    if (started() || !a?.starter || !a.starterRatings.includes(f.rating) || !a.hubs.includes(f.hub)) return;
    st.owned[a.code] = { hubs: [f.hub], free: true };
    st.ratings = [f.rating];
    st.location = f.hub;
    charge(0, `Type rating ${RATING[f.rating].name} (first rating, free)`);
    charge(0, `Airline ${a.name} (first airline, free)`);
    ui.sched = { here: true, page: 1 };
    payGrants();
    location.hash = "#/dashboard";
    toast(`Welcome to ${a.name}. You are based at ${f.hub}, rated on the ${RATING[f.rating].name}.`);
  },
  "buy-airline"(d) {
    const a = AL[d.code];
    const cost = a ? airlineCost(a) : 0, from = a && discountFrom(a.code);
    if (!a || owns(a.code) || st.balance < cost) return;
    const hub = freeHub(a);
    st.owned[a.code] = { hubs: [hub], paid: cost };   // what was paid caps what it sells for
    charge(-cost, `Airline ${a.name}, crew base ${hub}${from ? ` (${Math.round(FLOW_DISCOUNT * 100)}% flow-up discount from ${AL[from].name})` : ""}`);
    if (from) (st.flow ||= {})[from] = a.code;   // that regional's discount is spent
    toast(`You now own ${a.name}, based at ${hub}`);
  },
  "adm-link"(d) { Auth.api("POST", "admin/reset-link", { id: d.id }).then(r => { if (r.ok) adm.links[d.id] = r.link; else toast(r.error || "Could not make the link."); render(); }); },
  "adm-void"(d) {
    if (!confirm(`Void flight ${d.name}? Its pay and bonuses are taken back from the pilot.`)) return;
    Auth.api("POST", "admin/void", { id: d.id, flight: d.flight }).then(r => { toast(r.ok ? `Flight voided: ${fmtMoney(r.back)} taken back` : r.error || "Could not void the flight."); loadAdminPilot(d.id, true); loadAdmin(true); });
  },
  "adm-delete"(d) {
    if (!confirm(`Delete the account of ${d.name} for good? Their career, friends, shares and tracks go with it.`)) return;
    Auth.api("POST", "admin/delete", { id: d.id }).then(r => { toast(r.ok ? `${d.name}'s account is deleted` : r.error || "Could not delete the account."); if (r.ok) { delete adm.one[d.id]; location.hash = "#/admin"; loadAdmin(true); } });
  },
  "sell-airline"(d) {
    const a = AL[d.code];
    if (!a || !owns(a.code) || sellBlock(a)) return;
    const s = airlineSale(a.value, st.owned[a.code].paid), bids = st.bids.filter(b => b.airline === a.code), pct = Math.round(AIRLINE_SALE_TAX * 100);
    if (!confirm(`Sell ${a.name}?\n\nSale price: ${fmtMoney(s.price)}${s.price < a.value ? " (what you paid for it)" : ""}\nTax on the sale (${pct}%): -${fmtMoney(s.tax)}\nYou receive: ${fmtMoney(s.net)}\n\n`
      + `You lose its schedules${bids.length ? ` and your ${bids.length} bid${bids.length === 1 ? "" : "s"} on it` : ""}. Your type ratings stay. Buying it back costs the full price.`)) return;
    releasePremium(bids);
    st.bids = st.bids.filter(b => b.airline !== a.code);
    delete st.owned[a.code];
    charge(s.price, `Sold airline ${a.name}`);
    charge(-s.tax, `Tax on the sale of ${a.name} (${pct}%)`);
    toast(`${a.name} sold: ${fmtMoney(s.net)} after tax`);
  },
  "set-hub"(d) {
    if (!owns(d.code) || hasHub(d.code, d.id) || !AL[d.code].hubs.includes(d.id)) return;
    st.owned[d.code].hubs = [d.id];
    toast(`Your ${AL[d.code].name} crew base is now ${d.id}`);
  },
  "stock-range"(d) { ui.stock.range = d.r; },
  "stock-pick"(d) { ui.stocks.pick = d.code; ui.msg = {}; window.scrollTo({ top: 0, behavior: "smooth" }); },
  "stock-collect"() {
    hubChange("stocks/collect", {}).then(r => { if (r.ok) { market.data.mine = r.mine; toast("Dividends collected"); } else toast(r.error || "Could not collect."); render(); });
    return "hub";
  },
  "wager-accept"(d) {
    hubChange("wagers/accept", { wager: d.id }).then(r => { toast(r.ok ? "Wager on. Your next TropoCARS flight is your landing." : r.error || "Could not accept."); loadFriends(); });
    return "hub";
  },
  "wager-decline"(d) {
    flushCareer().then(() => Auth.api("POST", "wagers/decline", { wager: d.id })).then(r => { if (r.career) takeCareer(r.career, r.rev); loadFriends(); });
    return "hub";
  },
  // Pilot Shop: buy an item, then wear it or take it off. One title and one banner at a time, up to MAX_BADGES badges.
  "shop-buy"(d) {
    const it = ITEM[d.id], p = profile();
    if (!it || p.owned.includes(it.id) || st.balance < it.price) return;
    p.owned.push(it.id);
    charge(-it.price, `Pilot Shop: ${it.name} ${it.kind}`);
    act["shop-wear"](d);
  },
  "shop-wear"(d) {
    const it = ITEM[d.id], p = profile();
    if (!it || !p.owned.includes(it.id)) return;
    if (it.kind === "badge") {
      if (p.badges.includes(it.id)) p.badges = p.badges.filter(x => x !== it.id);
      else if (p.badges.length < MAX_BADGES) p.badges.push(it.id);
      else toast(`You can wear ${MAX_BADGES} badges. Take one off first.`);
    } else p[it.kind] = p[it.kind] === it.id ? null : it.id;
  },
  // A rating is free: the airline that trains the pilot pays, and the pilot owes it a training bond.
  "buy-rating"(d) {
    const g = RATING[d.id], a = AL[d.code];
    if (!g || !a || !owns(a.code) || st.ratings.includes(g.id) || !a.types.some(t => RATING_OF[t] === g)) return;
    if (st.bond) return toast(`Clear your ${st.bond.name} training bond first.`);
    st.ratings.push(g.id);
    st.bond = { rating: g.id, name: g.name, airline: a.code, amt: g.price, left: g.price, types: g.types };
    charge(0, `Type rating ${g.name}, trained by ${a.name} (bond ${fmtMoney(g.price)})`);
    toast(`${g.name} rating added. Fly ${fmtMoney(g.price)} of flight pay on it at ${a.name} to clear the bond.`);
  },
  "bond-pay"() {
    const b = st.bond;
    if (!b || st.balance < b.left) return;
    charge(-b.left, `Training bond paid off: ${b.name} at ${AL[b.airline]?.name || b.airline}`);
    delete st.bond;
    toast(`${b.name} training bond paid off. You can train on another type.`);
  },
  "flow-claim"(d) {
    const f = flowOf(d.code), to = AL[d.id];
    if (!f || !f.free || f.claimed || !owns(d.code) || f.hours < FLOW_HOURS || !to || owns(to.code) || !f.partners.includes(to)) return;
    st.owned[to.code] = { hubs: [to.hubs[0]], free: true };
    (st.flow ||= {})[d.code] = to.code;
    charge(0, `Airline ${to.name} (flow-up from ${AL[d.code].name}, free), crew base ${to.hubs[0]}`);
    toast(`You flowed up to ${to.name}, based at ${to.hubs[0]}. Train on one of its aircraft there.`);
    location.hash = `#/airline/${to.code}`;
  },
  "friend-request"(d) { Auth.api("POST", "friends/request", { id: d.id }).then(r => { toast(r.ok ? (r.friends ? "You are now friends" : "Request sent") : r.error || "Could not send the request."); loadFriends(); }); },
  "friend-accept"(d) { Auth.api("POST", "friends/accept", { id: d.id }).then(r => { toast(r.ok ? "You are now friends" : r.error || "Could not accept."); loadFriends(); }); },
  "friend-remove"(d) {
    if (d.ask && !confirm(`Remove ${d.name} from your friends?`)) return;
    Auth.api("POST", "friends/remove", { id: d.id }).then(() => { delete social.pilots[d.id]; loadFriends(); });
  },
  "auth-mode"(d) { ui.authMode = d.m; ui.msg = {}; },
  signout() { pushCareer().then(() => Auth.logout()).then(() => { toast("Signed out"); location.hash = "#/"; }); },
  page(d) { ui[d.key].page += Number(d.d); },
  lb(d) { ui.lb = d.k; },
  reset(d) { ui[d.key] = { log: { status: [] }, sched: { here: true, page: 1 }, up: { cats: [], page: 1 }, stocks: { page: 1 } }[d.key]; },
  "reset-demo"() {
    if (!confirm("Reset your Tropo career? Bids, flights, purchases and balance are wiped and you pick a new first airline.")) return;
    st = newState();
    ui.start = { page: 1 };
    toast("Career reset");
  },
};

document.addEventListener("click", e => {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  const before = location.hash;
  settleDays();   // a day that ended while the page was open
  // An action that has the hub change the career returns "hub": the career is then loaded from the hub, not saved from here.
  if (act[b.dataset.act]?.(b.dataset) !== "hub") save();
  if (location.hash === before) render();
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.cat) {
    const c = ui.up.cats;
    ui.up.cats = t.checked ? [...c, t.dataset.cat] : c.filter(x => x !== t.dataset.cat);
    ui.up.page = 1;
  } else if (t.dataset.multi) {
    const [k, field] = t.dataset.multi.split("."), list = (ui[k] ||= {})[field] || [];
    ui[k][field] = t.checked ? [...list, t.value] : list.filter(x => x !== t.value);
  } else if (t.dataset.f) {
    const [k, field] = t.dataset.f.split(".");
    (ui[k] ||= {})[field] = t.type === "checkbox" ? t.checked : t.value;
    if ("quiet" in t.dataset) return;          // typed fields the page does not redraw for
    if ("page" in ui[k]) ui[k].page = 1;
  } else return;
  render();
});
$("#navToggle").addEventListener("click", () => $("#side").classList.toggle("open"));
$("#authBtn").addEventListener("click", () => { if (!Auth.getPilot()) ui.authMode = "in"; location.hash = Auth.getPilot() ? "#/account" : "#/signin"; });

const submit = {
  login: f => Auth.login(f.email, f.password),
  register: f => Auth.register(f.email, f.password, f.name),
  rename: f => Auth.rename(f.name),
  password: f => Auth.changePassword(f.current, f.next),
  delete: f => (confirm("Delete your Tropo account for good?") ? Auth.deleteAccount(f.password) : null),
  forgot: async f => {
    const r = await Auth.api("POST", "auth/forgot", { email: f.email });
    return r.ok ? { ...r, done: r.mail ? "If that email has an account, a link is on its way. It works for one hour." : "Password reset by email is not set up yet. Ask a Tropo admin for a reset link." } : r;
  },
  reset: f => Auth.resetPassword(f.token, f.password),
  admEvent: async f => { const r = await Auth.api("POST", "admin/event", { airport: f.airport, pct: f.pct }); if (r.ok) { evt.at = 0; await loadAdmin(true); } return r.ok ? { ...r, done: `This week's airport is ${r.event.airport} at ${r.event.pct}%.` } : r; },
  admBalance: async f => { const r = await Auth.api("POST", "admin/balance", { id: f.id, amt: Number(f.amt), reason: f.reason }); if (r.ok) { await loadAdminPilot(f.id, true); loadAdmin(true); } return r.ok ? { ...r, done: `Done. The balance is now ${fmtMoney(r.balance)}.` } : r; },
  // Check a FlightAware link: the hub looks the flight up on FlightStats; its airline's flights are loaded to spot one already listed.
  async import(f) {
    ui.impLink = f.link.trim();
    ui.imp = null;
    const r = await Auth.api("POST", "schedule/lookup", { link: ui.impLink });
    if (r.ok && AL[r.flight.airline] && !legsCache[r.flight.airline]) {
      legsCache[r.flight.airline] = await getJson(`data/routes/${r.flight.airline}.json`).then(x => expandLegs(r.flight.airline, x, AIRPORTS), () => []);
    }
    if (r.ok) ui.imp = { ...r.flight, listed: r.listed };
    return r;
  },
};
submit["friend-find"] = async f => {
  const r = await Auth.api("POST", "friends/find", { name: f.name });
  social.found = r.ok ? r.matches : null;
  return r;
};
// The hub moves the money between the two careers, so this browser's career is saved first and the hub's copy loaded after.
submit["friend-send"] = async f => {
  const amount = Math.round(Number(f.amount) * 100) / 100, name = social.data?.friends.find(p => p.id === f.id)?.name || "your friend";
  if (!(await flushCareer())) return { ok: false, error: "Your career could not be saved just now. Try again." };
  const r = await Auth.api("POST", "friends/send", { id: f.id, amount, rev: account.rev });
  if (r.career) takeCareer(r.career, r.rev);
  if (r.ok) { social.data.sent7 = r.sent7; toast(`Sent ${fmtMoney(amount)} to ${name}`); }
  return { ...r, done: r.ok ? `Sent ${fmtMoney(amount)} to ${name}.` : "" };
};
submit["stock-trade"] = async f => {
  const n = Math.round(Number(f.shares)), sell = f.side === "sell";
  const r = await hubChange("stocks/trade", { airline: f.airline, shares: sell ? -n : n });
  if (r.ok) { if (market.data) market.data.mine = r.mine; if (stockPage.data) stockPage.data.mine = r.mine; stockPage.at = 0; toast(`${sell ? "Sold" : "Bought"} ${n} ${f.airline} ${n === 1 ? "share" : "shares"}`); }
  return { ...r, done: r.ok ? st.tx[0]?.desc + "." : "" };
};
submit["wager-offer"] = async f => {
  const name = social.data?.friends.find(p => p.id === f.id)?.name || "your friend";
  const r = await hubChange("wagers/offer", { id: f.id, amount: Math.round(Number(f.amount)) });
  if (r.ok) loadFriends();
  return { ...r, done: r.ok ? `Wager offered to ${name}. Your stake is held until it is decided.` : "" };
};
const DONE = { rename: "Name saved.", password: "Password changed." };
document.addEventListener("submit", async e => {
  const form = e.target.closest("[data-form]");
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form, key = kind === "login" || kind === "register" || kind === "reset" ? "auth" : kind;
  const btn = form.querySelector("[type=submit]");
  btn.disabled = true;
  const fields = Object.fromEntries(new FormData(form));
  if (e.submitter?.name) fields[e.submitter.name] = e.submitter.value;
  const r = await submit[kind](fields);
  if (!r) { btn.disabled = false; return; }
  ui.msg = { [key]: { ok: r.ok, text: r.ok ? r.done || DONE[kind] || "" : r.error || "Something went wrong. Try again." } };
  if (r.ok && key === "auth") { toast(`Welcome, ${Auth.getPilot().name}`); location.hash = "#/dashboard"; }
  else if (r.ok && kind === "delete") { toast("Account deleted"); location.hash = "#/"; }
  else render();
});
window.addEventListener("hashchange", () => { ui.msg = {}; render(); });
window.addEventListener("tropo-auth-changed", () => { if (st) { renderShell(location.hash.replace(/^#\/?/, "").split("/")[0] || "dashboard"); syncAccount(); } });
$("#main").innerHTML = '<div class="wrap"><div class="empty">Loading Tropo&hellip;</div></div>';
loadWorld().then(() => { st = loadState(); settleDays(); render(); loadImports(); syncAccount(); }, () => {
  $("#main").innerHTML = '<div class="wrap"><div class="empty">Tropo could not load its airline data. Check your connection and reload.</div></div>';
});
// Restore the sign-in (syncAccount then loads the account's career). Signed out, the site is its landing page.
Auth.restore().then(() => { authChecked = true; render(); });
