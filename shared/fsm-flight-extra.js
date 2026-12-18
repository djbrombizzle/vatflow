/**
 * Extra flight data for the FSM's Flight Info and Flight Detail (pure; no DOM, no fetch).
 *
 * VATSIM gives more than the ADL fields the FSM guide lists: the filed en-route time, fuel, alternate,
 * equipment, squawks, and ICAO item 18 remarks with EET/ (elapsed time to each FIR boundary). From those
 * this module works out the FIR of a foreign departure, the US entry / exit times, an estimated actual
 * departure for flights first seen airborne, departure / arrival fix estimates, flight progress and the
 * centre controllers online. Every derived time is an estimate: the windows mark them with "~".
 */

const MIN = 60e3, HOUR = 3600e3;

/* ---------------------------------------------------------------- durations, remarks */

/** "1253" or "12:53" (hhmm) → minutes; "" / "0" / bad → null. */
export function hhmmToMin(v) {
  const s = String(v ?? "").replace(":", "").trim();
  if (!/^\d{1,4}$/.test(s)) return null;
  const n = s.padStart(4, "0");
  const m = +n.slice(0, 2) * 60 + +n.slice(2);
  return m > 0 ? m : null;
}
/** Minutes → "12:53". */
export const minToHhmm = (m) => (m == null ? "-" : `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`);

/** ICAO item 18 indicators, in the order the Remarks panel lists them. */
export const ITEM18 = {
  REG: "Registration", OPR: "Operator", PER: "Performance category", DOF: "Date of flight", PBN: "PBN capability",
  NAV: "Navigation equipment", COM: "Communications", DAT: "Datalink", SUR: "Surveillance", CODE: "Mode S code",
  SEL: "SELCAL", TYP: "Aircraft type", DEP: "Departure", DEST: "Destination", ALTN: "Alternate", RALT: "En-route alternates",
  TALT: "Take-off alternate", STS: "Special handling", RVR: "RVR minimum", ORGN: "Originator", EET: "Elapsed times", RMK: "Remarks",
};
/** PBN codes (ICAO Doc 4444, item 18 PBN/). */
export const PBN = {
  A1: "RNAV 10 (RNP 10)", B1: "RNAV 5 all", B2: "RNAV 5 GNSS", B3: "RNAV 5 DME/DME", B4: "RNAV 5 VOR/DME", B5: "RNAV 5 INS/IRS", B6: "RNAV 5 LORAN C",
  C1: "RNAV 2 all", C2: "RNAV 2 GNSS", C3: "RNAV 2 DME/DME", C4: "RNAV 2 DME/DME/IRU", D1: "RNAV 1 all", D2: "RNAV 1 GNSS", D3: "RNAV 1 DME/DME", D4: "RNAV 1 DME/DME/IRU",
  L1: "RNP 4", O1: "RNP 1 all", O2: "RNP 1 GNSS", O3: "RNP 1 DME/DME", O4: "RNP 1 DME/DME/IRU", S1: "RNP APCH", S2: "RNP APCH with BARO-VNAV", T1: "RNP AR APCH with RF", T2: "RNP AR APCH without RF",
};
export const PER = { A: "A (< 91 kt Vat)", B: "B (91-120 kt)", C: "C (121-140 kt)", D: "D (141-165 kt)", E: "E (166-210 kt)", H: "H (helicopter)" };
const VOICE = { V: "Full voice", R: "Receive only (text out)", T: "Text only" };

/**
 * Item 18 remarks → {fields: [{key, label, value, decoded}], eet: [{pt, min}], voice, simbrief, tcas, raw}.
 * Tokens are KEY/value up to the next KEY/; the VATSIM voice flag (/V/, /R/, /T/) is taken out.
 */
export function parseRemarks(text) {
  const raw = String(text || "").toUpperCase().replace(/\s+/g, " ").trim();
  const out = { fields: [], eet: [], voice: null, simbrief: /SIMBRIEF/.test(raw), tcas: /\bTCAS\b/.test(raw), raw };
  if (!raw) return out;
  let s = raw;
  const v = /(?:^|\s)\/([VRT])\/(?=\s|$)/.exec(s);
  if (v) { out.voice = VOICE[v[1]]; s = s.replace(v[0], " "); }
  const re = /(?:^|\s)([A-Z]{2,4})\/(.*?)(?=\s[A-Z]{2,4}\/|$)/g;
  let m, any = false;
  while ((m = re.exec(s))) {
    any = true;
    const key = m[1], value = m[2].trim();
    const f = { key, label: ITEM18[key] || key, value };
    if (key === "PBN") f.decoded = (value.match(/[A-Z]\d/g) || []).map((c) => `${c} ${PBN[c] || ""}`.trim()).join(", ");
    if (key === "PER") f.decoded = PER[value[0]] || "";
    if (key === "DOF" && /^\d{6}$/.test(value)) f.decoded = `20${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4)}`;
    if (key === "EET") {
      for (const tok of value.split(" ")) {
        const e = /^([A-Z0-9]{2,11}?)(\d{4})$/.exec(tok);
        if (e) out.eet.push({ pt: e[1], min: hhmmToMin(e[2]) ?? 0 });
      }
      f.decoded = out.eet.map((e) => `${e.pt} +${minToHhmm(e.min)}`).join("  ");
    }
    out.fields.push(f);
  }
  if (!any && s.trim()) out.fields.push({ key: "RMK", label: ITEM18.RMK, value: s.trim() });
  out.fields.sort((a, b) => order(a.key) - order(b.key));
  return out;
}
const order = (k) => { const i = Object.keys(ITEM18).indexOf(k); return i < 0 ? 99 : i; };

/* ---------------------------------------------------------------- FIRs */

/** US ARTCCs (domestic) and the US oceanic FIRs, as FSM centre ids. */
export const US_DOMESTIC = ["ZAB", "ZAU", "ZBW", "ZDC", "ZDV", "ZFW", "ZHU", "ZID", "ZJX", "ZKC", "ZLA", "ZLC", "ZMA", "ZME", "ZMP", "ZNY", "ZOA", "ZOB", "ZSE", "ZTL", "ZAN", "ZHN"];
export const US_OCEANIC = ["ZAK", "ZWY", "ZAP", "ZMO", "ZUA", "ZSU"];

/** A FIR code from EET or a feed (KZAU, PAZA, PHZH, KZAK) → FSM centre id (ZAU, ZAN, ZHN, ZAK), else the code. */
export function centerOfFir(code) {
  const c = String(code || "").toUpperCase();
  if (/^KZ[A-Z]{2}$/.test(c)) return c.slice(1);
  return { PAZA: "ZAN", PAZN: "ZAP", PHZH: "ZHN", PGZU: "ZUA", TJZS: "ZSU", KZWY: "ZWY", KZAK: "ZAK", KZMA: "ZMA" }[c] || c;
}
export const isUsCenter = (id) => US_DOMESTIC.includes(id) || US_OCEANIC.includes(id);
/** EET point that is a FIR boundary (4 letters, not a lat/lon or a 5-letter fix). */
export const isFirCode = (pt) => /^[A-Z]{4}$/.test(pt);

/**
 * Canadian FIR of an airport by position (FSM centre ids CZV, CZE, CZW, CZY, CZU, CZM, CZQ). The
 * boundaries are simplified to longitude bands, which is right for the airports VATSIM pilots use.
 */
export function canadianFir(lat, lon) {
  if (lat == null || lon == null) return null;
  if (lon < -120) return lat > 60 ? "CZE" : "CZV";
  if (lon < -102) return "CZE";
  if (lon < -88.5) return lat > 60 ? "CZE" : "CZW";
  if (lon < -76.5) return "CZY";
  if (lon < -66) return lon > -69 && lat < 48 ? "CZM" : "CZU";
  return lon > -60 && lat > 46.5 ? "CZQ" : "CZM";
}

/** FIR by airport where a country has several FIRs and the prefix doesn't tell them apart. */
const FIR4 = {
  EDDM: "EDMM", EDDN: "EDMM", EDDS: "EDGG", EDDH: "EDWW", EDDW: "EDWW", EDDV: "EDWW", EDDB: "EDWW", EDDP: "EDWW", EDDC: "EDWW",
  LFPG: "LFFF", LFPO: "LFFF", LFLL: "LFMM", LFML: "LFMM", LFMN: "LFMM", LFBO: "LFBB", LFBD: "LFBB", LFRS: "LFRR", LFSB: "LFFF",
  LIMC: "LIMM", LIML: "LIMM", LIPZ: "LIPP", LIRF: "LIRR", LIRN: "LIRR", LICC: "LIRR",
};
/** FIR by ICAO prefix (two letters, or three where a country has several FIRs). */
const FIR3 = {
  EGP: "EGPX", EDD: "EDGG", EDM: "EDMM", EDW: "EDWW", LIR: "LIRR", LIC: "LIRR", LIB: "LIBB", LEB: "LECB", LEM: "LECM", LEP: "LECB", LEC: "LECB",
  LTF: "LTBB", LTB: "LTBB", LTA: "LTAA", LTC: "LTAA", OEJ: "OEJD", OER: "OEJD", OED: "OEJD", WAD: "WAAF", WIM: "WIIF", WII: "WIIF", VVN: "VVHN", VVD: "VVHN",
  YBB: "YBBB", YBC: "YBBB", YBR: "YBBB", YSS: "YBBB", YSC: "YBBB", YBA: "YBBB", RJF: "RJJJ", RJC: "RJJJ", RJB: "RJJJ",
};
const FIR2 = {
  VH: "VHHK", VM: "VMMC", RC: "RCAA", RJ: "RJJJ", RO: "RJJJ", RK: "RKRR", RP: "RPHI", VT: "VTBB", WS: "WSJC", WM: "WMFC", WB: "WMFC", WI: "WIIF", WA: "WAAF",
  VV: "VVTS", VD: "VDPP", VL: "VLVT", VY: "VYYF", VA: "VABF", VE: "VECF", VI: "VIDF", VO: "VOMF", VC: "VCCF", VN: "VNSM", VG: "VGFR", OP: "OPKR",
  OM: "OMAE", OT: "OTDF", OB: "OBBB", OK: "OKAC", OE: "OEJD", OJ: "OJAC", OL: "OLBB", LL: "LLLL", OI: "OIIX", OR: "ORBB", OO: "OOMM",
  ZB: "ZBPE", ZG: "ZGZU", ZH: "ZHWH", ZJ: "ZJSA", ZL: "ZLHW", ZP: "ZPKM", ZS: "ZSHA", ZU: "ZUUU", ZW: "ZWUQ", ZY: "ZYSH", ZM: "ZMUB", ZK: "ZKKP",
  YM: "YMMM", YP: "YMMM", YB: "YBBB", YS: "YMMM", YA: "YMMM", NZ: "NZZC", NF: "NFFF", NT: "NTTT", NW: "NWWW", AY: "AYPM",
  EG: "EGTT", EI: "EISN", LF: "LFFF", ED: "EDGG", ET: "EDGG", EH: "EHAA", EB: "EBBU", EL: "EBBU", LS: "LSAS", LO: "LOVV", LI: "LIMM", LE: "LECM", GC: "GCCC",
  LP: "LPPC", EK: "EKDK", EN: "ENOR", ES: "ESAA", EF: "EFIN", EP: "EPWW", LK: "LKAA", LH: "LHCC", LZ: "LZBB", LR: "LRBB", LG: "LGGG", LT: "LTAA",
  BI: "BIRD", BG: "BGGL", EE: "EETT", EV: "EVRR", EY: "EYVL", LY: "LYBA", LD: "LDZO", LJ: "LJLA", LW: "LWSS", LA: "LAAA", LB: "LBSR", LU: "LUUU",
  UK: "UKBV", LC: "LCCC", LM: "LMMM", LQ: "LQSB", UU: "UUWV", UL: "ULLL", UH: "UHHH", UN: "UNNT", US: "USSV", UW: "UWWW", UR: "URRV", UA: "UAAA", UG: "UGGG", UB: "UBBA", UD: "UDDD",
  MM: "MMFR", MU: "MUFH", MK: "MKJK", MD: "MDCS", MT: "MTEG", MY: "MYNA", TT: "TTZP", TB: "TTZP", TL: "TTZP", TF: "TTZP", TN: "TNCF", MP: "MPZL",
  MG: "MHCC", MH: "MHCC", MN: "MHCC", MR: "MHCC", MS: "MHCC", MZ: "MHCC", MW: "MWCR", TX: "TXKF",
  SB: "SBBS", SC: "SCEZ", SA: "SAEF", SK: "SKED", SE: "SEGU", SP: "SPIM", SV: "SVZM", SU: "SUEO", SG: "SGFA", SL: "SLLF", SM: "SMPM", SY: "SYGC", SO: "SOOO",
  FA: "FAJA", HE: "HECC", DN: "DNKK", HK: "HKNA", GM: "GMMM", DT: "DTTC", DA: "DAAA", GO: "GOOO", HA: "HAAA", FM: "FMMM", FI: "FIMM", HT: "HTDC", FZ: "FZZA",
  GV: "GVSC", DG: "DGAC", DI: "DIII", HL: "HLLL", HS: "HSSS", FQ: "FQBE", FV: "FVHF", FL: "FLFI", FY: "FYWF", FB: "FBGR",
};
/**
 * The FIR or centre of a departure airport: US airports → their ARTCC (from `artcc`), Canadian ones by
 * position, others by ICAO prefix. Returns {id, us, kind: "artcc" | "canada" | "prefix" | null}.
 */
export function firOf(icao, { artcc = null, ll = null } = {}) {
  const a = String(icao || "").toUpperCase();
  if (artcc) return { id: artcc, us: true, kind: "artcc" };
  if (/^C[YZ][A-Z]{2}$/.test(a) || (/^C[A-Z0-9]{3}$/.test(a) && ll && ll[0] > 41 && ll[1] < -50)) {
    const c = ll ? canadianFir(ll[0], ll[1]) : null;
    return c ? { id: c, us: false, kind: "canada" } : { id: null, us: false, kind: null };
  }
  if (/^P[AH]/.test(a)) return { id: a[1] === "A" ? "ZAN" : "ZHN", us: true, kind: "artcc" };
  if (/^K[A-Z0-9]{3}$/.test(a)) return { id: null, us: true, kind: null };
  const id = FIR4[a] || FIR3[a.slice(0, 3)] || FIR2[a.slice(0, 2)] || null;
  return { id, us: false, kind: id ? "prefix" : null };
}

/* ---------------------------------------------------------------- times from EET */

/**
 * EET points with clock times: [{pt, min, t, center, us, fir}] from a departure time (ms).
 * `center` is the FSM centre id for FIR codes (KZAU → ZAU), `us` whether it is a US centre.
 */
export function eetTimes(eet, depTime) {
  return (eet || []).map((e) => {
    const fir = isFirCode(e.pt);
    const center = fir ? centerOfFir(e.pt) : null;
    return { ...e, fir, center, us: !!center && isUsCenter(center), t: depTime != null ? depTime + e.min * MIN : null };
  });
}
/**
 * US entry / exit from the EET boundary times: entry = the first US FIR boundary of a flight from abroad,
 * arrival-centre entry = the boundary of the arrival ARTCC, exit = the first foreign FIR after leaving
 * a US departure. Each is {pt, center, t, min} or null.
 */
export function entryExit(points, { depUs, arrUs, arrCenter } = {}) {
  const firs = (points || []).filter((p) => p.fir);
  const entry = !depUs && arrUs ? firs.find((p) => p.us) || null : null;
  const usEntry = !depUs && arrUs ? firs.find((p) => p.us && US_DOMESTIC.includes(p.center)) || null : null;
  const arrEntry = arrCenter ? firs.find((p) => p.center === arrCenter) || null : null;
  const exit = depUs && !arrUs ? firs.find((p) => !p.us) || null : null;
  return { entry, usEntry, arrEntry, exit };
}

/* ---------------------------------------------------------------- estimates */

/** Great-circle distance, nautical miles. */
export function distNm(a, b) {
  if (!a || !b) return null;
  const R = 3440.065, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/**
 * Estimated actual departure (wheels up) of a flight first seen airborne: back from where it was first
 * seen, at 90 % of its cruise speed (filed TAS, else groundspeed), less 5 minutes for the climb out.
 * Returns ms or null. Close to the airport (< 15 nm) it is the first-seen time less 3 minutes.
 */
export function estimateDeparture({ depLL, firstLL, firstAt, tas, gs }) {
  if (!depLL || !firstLL || !firstAt) return null;
  const d = distNm(depLL, firstLL);
  if (d < 15) return firstAt - 3 * MIN;
  const kt = Math.max(+tas || 0, +gs || 0, 140) * 0.9;
  return Math.round((firstAt - (d / kt) * HOUR - 5 * MIN) / MIN) * MIN;
}
/** Departure fix estimate: departure time + distance to the fix at a climbing average of 60 % of cruise speed (min 180 kt). */
export function departureFixEstimate({ depTime, depLL, fixLL, tas }) {
  if (depTime == null || !depLL || !fixLL) return null;
  const kt = Math.max((+tas || 300) * 0.6, 180);
  return Math.round((depTime + (distNm(depLL, fixLL) / kt) * HOUR) / MIN) * MIN;
}
/** Arrival fix estimate: ETA less the distance from the fix to the airport at 230 kt (descent and approach). */
export function arrivalFixEstimate({ eta, fixLL, arrLL }) {
  if (eta == null || !fixLL || !arrLL) return null;
  const d = distNm(fixLL, arrLL);
  if (d > 250) return null;
  return Math.round((eta - (d / 230) * HOUR) / MIN) * MIN;
}
/** Proposed arrival (PGTA): proposed gate departure + taxi + filed en-route time. */
export function proposedArrival(pgtd, eteMin, taxiMin = 10) {
  return pgtd != null && eteMin ? pgtd + (taxiMin + eteMin) * MIN : null;
}

/**
 * Progress along the route: {total, toGo, flown, pct}. total = the whole route (nm), toGo = what is left
 * from the aircraft (nm). Without a route, great-circle distances.
 */
export function progress({ totalNm, toGoNm, depLL, arrLL, pos }) {
  let total = totalNm, toGo = toGoNm;
  if (!(total > 0) && depLL && arrLL) total = distNm(depLL, arrLL);
  if (toGo == null && pos && arrLL) toGo = distNm(pos, arrLL);
  if (!(total > 0) || toGo == null) return null;
  toGo = Math.min(toGo, total);
  const flown = Math.max(0, total - toGo);
  return { total: Math.round(total), toGo: Math.round(toGo), flown: Math.round(flown), pct: Math.round((flown / total) * 100) };
}

/** Squawk check: {set, assigned, mismatch}. "0000"/empty assigned means none issued. */
export function squawkCheck(set, assigned) {
  const s = String(set ?? "").padStart(4, "0"), a = String(assigned ?? "").trim();
  const has = /^\d{4}$/.test(a) && a !== "0000";
  return { set: set != null && set !== "" ? s : "-", assigned: has ? a : "-", mismatch: has && s !== a };
}

/* ---------------------------------------------------------------- centre controllers */

/** Centre callsign prefixes that are not the ARTCC id (same table as ATC Ops, shared/atc-now.js). */
export const CTR_ALIASES = {
  CHI: "ZAU", C90: "ZAU", ORD: "ZAU", NYC: "ZNY", NY: "ZNY", DC: "ZDC", WAS: "ZDC", JAX: "ZJX",
  HOU: "ZHU", IAH: "ZHU", LA: "ZLA", LAX: "ZLA", LAS: "ZLA", SF: "ZOA", SFO: "ZOA", OAK: "ZOA",
  DEN: "ZDV", DAL: "ZFW", DFW: "ZFW", FTW: "ZFW", MIA: "ZMA", FLL: "ZMA", TPA: "ZMA", BOS: "ZBW",
  SEA: "ZSE", PDX: "ZSE", ATL: "ZTL", CLT: "ZTL", MEM: "ZME", BNA: "ZME", SLC: "ZLC", PHX: "ZAB",
  ABQ: "ZAB", IND: "ZID", CVG: "ZID", CLE: "ZOB", DTW: "ZOB", PIT: "ZOB", MSP: "ZMP", KC: "ZKC",
  STL: "ZKC", ANC: "ZAN", HNL: "ZHN",
};
/** The ARTCC a centre callsign belongs to: CHI_33_CTR → ZAU, ZNY_1_CTR → ZNY, NY_CTR → ZNY. */
export function artccOfCallsign(cs) {
  const m = /^([A-Z0-9]+)_(?:[A-Z0-9]+_)*(CTR|FSS)$/.exec(String(cs || "").toUpperCase());
  if (!m) return null;
  const p = m[1];
  if (CTR_ALIASES[p]) return CTR_ALIASES[p];
  if (US_DOMESTIC.includes(p)) return p;
  if (US_DOMESTIC.includes("Z" + p)) return "Z" + p;
  return null;
}
/** Centre controllers online for an ARTCC: [{callsign, freq, name}] from the VATSIM feed's controllers. */
export function centerControllers(artcc, controllers) {
  if (!artcc) return [];
  return (controllers || [])
    .filter((c) => c.facility !== 0 && artccOfCallsign(c.callsign) === artcc)
    .map((c) => ({ callsign: String(c.callsign).toUpperCase(), freq: c.frequency, name: c.name || "" }))
    .sort((a, b) => a.callsign.localeCompare(b.callsign));
}
