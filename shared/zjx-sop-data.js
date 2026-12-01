/**
 * ZJX SOP crossing restrictions — vZJX-ZJX 7110.65Y v1.4 (22 Jan 2026),
 * Chapters 4–9 sector "Descent Table"s, plus the few crossing/spacing rules
 * that only appear in a sector's General Procedures. Used by zjx-crossings.html.
 *
 * ROWS: [sector, for, qualifier, routing, restriction, to, note, speed, label]
 * The first six columns follow shared/zdc-sop-data.js so the ZDC matcher
 * (shared/zdc-sop-match.js matchFlight with ctx.rows) works unchanged:
 *   sector     — ZJX sector whose descent table lists the row
 *   for        — destination(s): "KMCO", "KORL/KISM", "ATL+" (plus satellites
 *                within 35 nm), "CLT SATS"; terminal areas are spelled out as
 *                their airports with "+" and `label` holds the SOP's wording
 *   qualifier  — "JET" / "TP" when the SOP limits a row to turbojets/turboprops
 *   routing    — STAR column: "#" = any revision, " / " = alternate routings,
 *                "[A/B]" = either fix, (..) = condition shown as a note;
 *                empty = every arrival to that destination through the sector
 *   restriction— altitude column as printed
 *   to         — sector or facility the row hands to / is measured against:
 *                "78" (Sector 78 BDRY / HO 78), "ZMA" (ARTCC BDRY),
 *                "TLH APP" (approach BDRY); "" when the SOP names none
 *   note, speed— the SOP's Note and Speed columns
 */

export const SOP_ID = "vZJX-ZJX 7110.65Y v1.4";
export const SOP_DATE = "2026-01-22";

/** Table 1 — ZJX operating positions: sector → [name, area, stratum]. */
export const SECTOR_INFO = {
  "16": ["Mayo", "Central", "High"], "17": ["Perry", "Central", "High"], "32": ["Ozark", "Central", "Ultra-high"],
  "33": ["Geneva", "Central", "High"], "34": ["Seminole", "Central", "High"], "85": ["Micanopy", "Central", "Ultra-high"],
  "86": ["Zephyr", "Central", "Ultra-high"],
  "47": ["Summer", "East", "High"], "48": ["Georgetown", "East", "Ultra-high"], "49": ["Moultrie", "East", "Ultra-high"],
  "50": ["Alma", "East", "High"], "65": ["Ridgeway", "East", "Ultra-high"], "66": ["Aiken", "East", "High"],
  "14": ["Cedar Key", "Gulf", "Low"], "15": ["Ocala", "Gulf", "Low"], "77": ["Taylor", "Gulf", "Low"],
  "78": ["Lake City", "Gulf", "High"], "87": ["Lawtey", "Gulf", "Ultra-high"], "88": ["Darbs", "Gulf", "Low"],
  "35": ["Torry", "North", "High"], "51": ["Knemo", "North", "Ultra-high"], "52": ["Metta", "North", "High"],
  "53": ["Brunswick", "North", "Low"], "54": ["Jekyll", "North", "Low"], "71": ["Florence", "North", "Low"],
  "72": ["Columbia", "North", "Low"], "73": ["Allendale", "North", "Low"], "74": ["Charleston", "North", "Low"],
  "57": ["St. Johns", "South", "Low"], "58": ["St. Augustine", "South", "High"], "67": ["Hunter", "South", "Ultra-high"],
  "68": ["States", "South", "High"], "75": ["Green Cove", "South", "High"], "76": ["Keystone", "South", "Ultra-high"],
  "10": ["Crestview", "West", "Low"], "11": ["Brewton", "West", "High"], "12": ["Albany", "West", "Low"],
  "21": ["Enterprise", "West", "Ultra-high"], "28": ["Tallahassee", "West", "Low"], "29": ["Waycross", "West", "Low"],
  "30": ["Nepta", "West", "High"], "31": ["St. George", "West", "Ultra-high"],
};

export const SECTORS = Object.fromEntries(Object.entries(SECTOR_INFO).map(([k, v]) => [k, v[0]]));
export const AREAS = ["Central", "East", "Gulf", "North", "South", "West"];

/** SOP section of each sector's descent table (or General Procedures when it has none). */
export const SECTOR_REF = {
  "16": "4.1.2", "17": "4.2.2", "32": "4.3.2", "33": "4.4.1", "34": "4.5.1", "85": "4.6.1", "86": "4.7.1",
  "47": "5.1.2", "48": "5.2.2", "49": "5.3.2", "50": "5.4.2", "65": "5.5.2", "66": "5.6.2",
  "14": "6.1.2", "15": "6.2.2", "77": "6.3.2", "78": "6.4.2", "87": "6.5.2", "88": "6.6.2",
  "35": "7.1.1", "51": "7.2.2", "52": "7.3.2", "53": "7.4.1", "54": "7.5.2", "71": "7.6.2",
  "72": "7.7.2", "73": "7.8.2", "74": "7.9.2",
  "57": "8.1.2", "58": "8.2.2", "67": "8.3.2", "68": "8.4.2", "75": "8.5.2", "76": "8.6.2",
  "10": "9.1.2", "11": "9.2.2", "12": "9.3.2", "21": "9.4.2", "28": "9.5.2", "29": "9.6.2",
  "30": "9.7.2", "31": "9.8.2",
};

/**
 * Sectors missing from the repo's sector polygons (data/artcc-sectors-*.geojson,
 * PERTI/vIFF), approximated by the sectors they sit over on the SOP's
 * Ultra-High chart (3.3). Used only to decide whether a route crosses them.
 */
export const SECTOR_FALLBACK = {
  "21": ["11"], "31": ["30"], "32": ["33", "34"], "48": ["47"], "51": ["52", "35"], "67": ["68"],
};

export const FACILITY_NAMES = {
  ZDC: "Washington ARTCC", ZHU: "Houston ARTCC", ZMA: "Miami ARTCC", ZTL: "Atlanta ARTCC",
  A80: "Atlanta TRACON", F11: "Central Florida TRACON", "JAX APP": "Jacksonville TRACON",
};

// Terminal areas the SOP names as a group.
const F11 = "MCO/ORL/SFB/ISM+";
const JAX = "JAX/CRG/NIP/VQQ/NRB/HEG/SGJ+";
const TPA = "TPA/PIE/MCF/TPF+";
const MSY = "MSY/NEW/NBG+";
const GPT = "GPT/BIX+";

export const ROWS = [
  // 4.1.2 Sector 16 Mayo
  ["16", "KDAB", "", "", "FL270", "", "Descend upon entering airspace", ""],
  ["16", "KJAX", "", "TEBOW#", "FL270", "", "Descend upon entering airspace", ""],
  ["16", "KTLH", "", "", "Sector 17 BDRY @ FL270", "88", "Handoff 88", ""],
  ["16", "KPBI", "", "TTYLR#", "PIE @ FL270", "", "", ""],
  ["16", "KPBI", "", "VUUDU#", "MOLIE @ FL270", "", "", ""],
  ["16", "KRSW", "", "JOSFF#", "BDRY @ FL270", "ZMA", "ZMA BDRY", ""],
  ["16", "KRSW", "", "TYNEE#", "OGGER @ FL270", "", "", ""],
  ["16", "KRSW", "", "SHFTY#", "INPIN AOB FL310", "", "", ""],
  ["16", "KPGD", "", "LUBBR#", "BATTN AOB FL270", "", "", ""],
  ["16", "KAPF", "", "ZEILR#", "PIE AOB FL310", "ZMA", "ZMA BDRY", ""],

  // 4.2.2 Sector 17 Perry
  ["17", "KDAB", "", "GNV", "45 NM NW of GNV @ FL240", "", "", ""],
  ["17", "KMCO", "", "GRNCH# / JAFAR#", "BDRY AOB FL270", "78", "Sector 78 BDRY", ""],
  ["17", "KSFB", "", "BITTE SHREK# / OCF V159 LEESE#", "BDRY AOB FL240", "16", "Sector 16 BDRY", ""],
  ["17", "KPIE", "", "BANGZ#", "LALAA @ FL270", "", "", ""],
  ["17", "KSRQ", "", "BANGZ#", "LALAA @ FL270", "", "", ""],
  ["17", "KRSW", "", "TYNEE#", "BDRY AOB FL350", "ZMA", "ZMA BDRY", ""],
  ["17", "KTPA", "", "MAATY#", "LEGGT @ FL270", "", "", ""],
  ["17", "KPGD", "", "LUBBR#", "AOB FL310", "16", "Sector 16 BDRY", ""],
  ["17", "KPGD", "", "PIKKR#", "BDRY @ FL270", "88", "Sector 88 BDRY", ""],

  // 4.3.2 Sector 32 Ozark
  ["32", "KTPA", "", "DADES#", "FL370", "", "Descend as soon as practical", ""],
  ["32", "KMCO", "", "", "FL370", "", "Descend as soon as practical", ""],
  ["32", "KPNS/KVPS", "", "", "FL370", "", "Descend as soon as practical", ""],

  // 4.4.1 Sector 33 Geneva
  ["33", "KDAB", "", "GNV", "BDRY AOB FL240", "78", "Sector 78 BDRY", ""],
  ["33", "KGNV", "", "", "BDRY AOB FL240", "78", "Sector 78 BDRY", ""],
  ["33", "KSFB", "", "BITTE SHREK# / OCF V159 LEESE#", "BDRY AOB FL240", "78", "Sector 78 BDRY", ""],
  ["33", "KJAX", "", "MARQO#", "ZOOSS @ FL240", "", "", ""],
  ["33", "KMCO", "", "GRNCH#", "ISSZZ @ FL290", "", "", ""],
  ["33", "KORL", "", "JAFAR# / LEESE#", "BDRY @ FL270", "17", "Sector 17 BDRY", ""],
  ["33", "KISM", "", "JAFAR# / LEESE#", "BDRY @ FL270", "17", "Sector 17 BDRY", ""],
  ["33", "KTPA", "JET", "DADES#", "BDRY AOB FL310", "78", "Sector 78 BDRY", ""],
  ["33", "KTPA", "TP", "DADES#", "BDRY AOB FL270", "78", "Sector 78 BDRY", ""],

  // 4.5.1 Sector 34 Seminole
  ["34", "KDAB", "", "GNV", "BDRY AOB FL240", "78", "Sector 78 BDRY", ""],
  ["34", "KSFB", "", "BITTE SHREK# / OCF V159 LEESE#", "BDRY AOB FL240", "78", "Sector 78 BDRY", ""],
  ["34", "KMCO/KORL/KISM", "", "GRNCH# / JAFAR#", "BDRY AOB FL270", "17", "Sector 17 BDRY", ""],
  ["34", "KPNS/KVPS", "", "", "BDRY AOB FL240", "11", "Sector 11 BDRY", ""],
  ["34", "KPNS", "", "DEFUN", "BDRY AOB FL300", "11", "Sector 11 BDRY", ""],
  ["34", "KATL", "", "GNDLF# / HOBTT#", "BDRY AOB FL340", "ZTL", "ZTL BDRY", ""],

  // 5.1.2 Sector 47 Summer
  ["47", "KJAX", "", "ESENT LUNNI#", "BDRY AOB FL300", "68", "Sector 68 BDRY", ""],
  ["47", "KCLT", "", "CRVET STOCR# / CRVET RASLN#", "CRVET @ FL240", "", "", ""],
  ["47", "KCLT", "", "CHRGR STOCR# / CHRGR RASLN#", "CHRGR @ FL240", "", "", ""],
  ["47", "KCLT", "", "SHLBI STOCR# / SHLBI RASLN#", "SHLBI @ FL240", "", "", ""],
  ["47", "KCLT", "", "STOCR# / RASLN#", "40 NM S of FLO @ FL240", "", "", ""],
  ["47", "CLT SATS", "", "RASLN#", "BDRY AOB FL240", "", "", "", "CLT satellites"],
  // 7.9.1 (Charleston general procedures)
  ["47", "SAV/SVN", "", "", "20 NM out of CHS @ FL240", "74", "Clear via CHS..LGRHD..SOOOP direct destination; normally handoff to Charleston low (7.9.1)", ""],

  // 5.2.2 Sector 48 Georgetown
  ["48", "KCLT", "", "STOCR# / RASLN#", "FL350", "47", "Descend upon entering airspace, HO 47", ""],
  ["48", "KMCO", "", "", "GTOUT#/SNFLD# per flow", "", "Route via the correct STAR for the airport's landing direction", ""],

  // 5.3.2 Sector 49 Moultrie
  ["49", "KMCO", "", "GRNCH# / LEESE#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "KMCO", "", "HUNKR BRKWL JAFAR#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "KMLB", "", "OMN BITHO#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "KSFB", "", "MMOSS SHREK#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "KSFB", "", "CYNTA OCF V159 LEESE#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "KSFB", "", "KYLEG TTHOR#", "FL350", "50", "Descend upon entering airspace, HO 50", ""],
  ["49", "ATL+", "", "", "BDRY AOB FL350", "ZTL", "Route via the advertised directional STAR where practical", "", "ATL and satellites"],
  ["49", "SRQ/VNC/LAL", "", "KYYUU LUBBR# / GNV VARZE BREKR", "BDRY AOB FL380", "", "", ""],

  // 5.4.2 Sector 50 Alma
  ["50", "KDAB", "", "KYLEG TTHOR#", "KYLEG @ FL240", "", "", ""],
  ["50", "KJAX", "", "OHDEA#", "ILTAC @ FL240", "", "", ""],
  ["50", "KMCO", "", "GRNCH# / LEESE#", "BDRY AOB FL340", "78", "Sector 78 BDRY", ""],
  ["50", "KMCO", "", "HUNKR BRKWL JAFAR#", "BDRY AOB FL300", "78", "Sector 78 BDRY", ""],
  ["50", "KMLB", "", "OMN BITHO#", "BDRY AOB FL340", "75", "Sector 75 BDRY", ""],
  ["50", "KORL/KISM", "", "HUNKR BRKWL JAFAR#", "BDRY AOB FL300", "78", "Sector 78 BDRY", ""],
  ["50", "KORL/KISM", "", "KYLEG TTHOR#", "KYLEG @ FL240", "", "", ""],
  ["50", "KSFB", "", "MMOSS SHREK#", "BDRY AOB FL260", "78", "Sector 78 BDRY", ""],
  ["50", "KSFB", "", "CYNTA OCF V159 LEESE#", "BDRY AOB FL260", "78", "Sector 78 BDRY", ""],
  ["50", "KSFB", "", "KYLEG TTHOR#", "KYLEG @ FL240", "", "", ""],
  ["50", "ATL+", "", "", "BDRY AOB FL350", "ZTL", "Route via the advertised directional STAR where practical", "", "ATL and satellites"],
  ["50", "KTPA", "TP", "", "BDRY AOB FL260", "78", "Turboprops only; Sector 78 BDRY", ""],
  // 5.4.1 (Alma general procedures)
  ["50", F11, "", "", "7 MIT", "78", "In trail to Lake City regardless of altitude; release turns and descent within 15 NM of the boundary (5.4.1)", "", "F11 complex"],

  // 5.5.2 Sector 65 Ridgeway
  ["65", "KJAX", "", "LUNNI#", "FL350", "66", "Descend upon entering airspace, HO 66", ""],
  ["65", "KMCO", "", "", "GTOUT#/SNFLD# per flow", "", "Route via the correct STAR for landing direction", ""],
  ["65", "KSAV", "", "CANTR PLZZZ", "FL350", "66", "Descend upon entering airspace, HO 66", ""],
  ["65", "RDU+", "", "DMSTR#", "FL350", "66", "Descend upon entering airspace, HO 66", "", "RDU and satellites"],
  ["65", "RDU+", "", "BUZZY#", "FL350", "66", "Descend upon entering airspace, HO 66", "", "RDU and satellites"],
  ["65", "KATL", "", "JJEDI# / SITTH#", "AOB FL360", "ZTL", "Even altitude", ""],

  // 5.6.2 Sector 66 Aiken
  ["66", "KJAX", "", "LUNNI#", "BDRY AOB FL300", "68", "Sector 68 BDRY", ""],
  ["66", "KMCO", "", "", "GTOUT#/SNFLD# per flow", "", "Route via the correct STAR for landing direction", ""],
  ["66", "KSAV", "", "CANTR PLZZZ", "CANTR @ FL240", "", "", ""],
  ["66", "RDU+", "", "DMSTR#", "20 NM S of JURDI @ FL240", "71", "Sector 71 descends to the ZDC BDRY: turbojets AOB FL210, turboprops AOB 170", "", "RDU and satellites"],
  ["66", "RDU+", "", "BUZZY#", "20 NM S of TENNI @ FL240", "71", "Sector 71 descends to the ZDC BDRY: turbojets AOB FL210, turboprops AOB 170", "", "RDU and satellites"],
  ["66", "KATL", "", "JJEDI# / SITTH#", "AOB FL360", "ZTL", "Even altitude", ""],

  // 6.1.2 Sector 14 Cedar Key
  ["14", F11, "", "BITTE JAFAR#", "Descend via", "", "Assigned coordinated direction of arrival", "", "F11 arrivals"],
  ["14", F11, "", "BITTE SHREK#", "WANDD @ 11,000", "JAX APP", "Handoff to JAX VITTS sector", "", "F11 arrivals"],

  // 6.2.2 Sector 15 Ocala
  ["15", F11, "", "GRNCH#", "Descend via", "", "Assigned coordinated direction of arrival", "", "F11 arrivals"],
  ["15", F11, "", "JAFAR#", "Descend via", "", "Assigned coordinated direction of arrival", "", "F11 arrivals"],
  ["15", F11, "", "LEESE#", "SHIMM @ 11,000", "", "", "South ops 250 kt", "F11 arrivals"],
  ["15", F11, "", "[BIGDE/BITTE] SHREK#", "WANDD @ 11,000", "JAX APP", "Transfer to JAX_APP for further descent", "", "F11 arrivals"],
  ["15", F11, "", "MMOSS SHREK#", "GRTNT @ 11,000", "JAX APP", "Transfer to JAX_APP for further descent", "", "F11 arrivals"],
  ["15", JAX, "", "TEBOW#", "MCFIE @ 12,000", "", "", "", "JAX TRACON"],
  ["15", JAX, "", "", "BDRY @ 11,000", "JAX APP", "", "", "JAX TRACON"],
  ["15", "KSRQ", "JET", "LUBBR#", "LUBBR @ 13,000", "", "Turbojets", ""],
  ["15", "KSRQ", "TP", "LUBBR#", "LUBBR @ 11,000", "", "Turboprops", ""],
  ["15", "KSRQ", "JET", "VARZE BREKR", "TPA BDRY AOB 13,000", "TPA APP", "Turbojets", ""],
  ["15", "KSRQ", "TP", "VARZE BREKR", "TPA BDRY AOB 11,000", "TPA APP", "Turboprops", ""],
  ["15", "KTPA/KPIE", "JET", "DADES#", "OLENE @ 13,000", "", "Turbojets", ""],
  ["15", "KPIE", "TP", "DADES#", "OLENE @ 9,000", "", "Turboprops", ""],
  ["15", "KTPA", "TP", "DADES#", "OLENE @ 11,000", "", "Turboprops", ""],
  ["15", "KTPA/KPIE", "JET", "DADES", "BDRY @ 13,000", "TPA APP", "DADES direct; turbojets", ""],
  ["15", "KPIE", "TP", "DADES", "BDRY @ 9,000", "TPA APP", "DADES direct; turboprops", ""],
  ["15", "KTPA", "TP", "DADES", "BDRY @ 11,000", "TPA APP", "DADES direct; turboprops", ""],
  ["15", "KPGD", "", "BREKR LUBBR#", "BREKR AOB FL210", "", "", ""],

  // 6.3.2 Sector 77 Taylor
  ["77", JAX, "", "MARQO#", "COROE @ 11,000", "", "", "", "JAX TRACON"],
  ["77", "KTLH", "", "", "BDRY @ 11,000", "TLH APP", "TLH APP BDRY", ""],
  ["77", "KVLD", "", "", "BDRY @ 11,000", "VAD APP", "VAD APP BDRY", ""],

  // 6.4.2 Sector 78 Lake City
  ["78", "KMCO", "", "JAFAR#", "BDRY AOB FL250", "15", "Sector 15 BDRY", ""],
  ["78", "KMCO", "", "GRNCH#", "ELITE @ FL260", "", "Must provide mandatory in-trail spacing to the F11 complex", ""],
  ["78", "KMCO", "", "LEESE#", "AOB FL270", "15", "Sector 15 BDRY", ""],
  ["78", "KMCO/KSFB", "TP", "SHREK#", "AOB FL240 descending to FL190", "15", "Sector 77/15 BDRY (turboprops)", ""],
  ["78", "KSFB", "", "SHREK# / OCF V159 LEESE#", "BDRY descending to FL240", "15", "Sector 15 BDRY", ""],
  ["78", "KATL", "", "", "BDRY AOB FL370", "", "Route via the advertised STAR where practical", ""],
  ["78", "KPGD", "", "LUBBR#", "Abeam BATTN AOB FL270", "", "Released for turns and descents", ""],
  ["78", "KSRQ", "", "LUBBR# / GNV VARZE BREKR", "Abeam SSPAZ/GNV @ FL270", "", "Released for turns and descents", ""],
  ["78", TPA, "", "DADES# / LZARD#", "Over or abeam CAPOH @ FL270", "", "", "", "TPA complex"],

  // 6.5.2 Sector 87 Lawtey
  ["87", "KPGD", "", "LUBBR#", "FL350", "78", "Descend upon entering airspace, HO 78", ""],

  // 6.6.2 Sector 88 Darbs
  ["88", JAX, "", "", "BDRY @ 11,000", "JAX APP", "JAX TRACON border", "", "JAX VITTS sector arrivals"],
  ["88", "KPIE", "JET", "BANGZ# / BANGZ", "BANGZ @ 10,000 / BDRY @ 10,000", "", "Turbojets", ""],
  ["88", "KPIE", "TP", "BANGZ# / BANGZ", "CORRL @ 9,000 / BDRY @ 9,000", "", "Turboprops", ""],
  ["88", "KSRQ", "JET", "BANGZ# / BANGZ", "BANGZ @ 13,000 / BDRY @ 13,000", "", "Turbojets", ""],
  ["88", "KSRQ", "TP", "BANGZ# / BANGZ", "CORRL @ 11,000 / BDRY @ 11,000", "", "Turboprops", ""],
  ["88", "KTPA", "JET", "MAATY#", "MAATY @ 11,000", "", "Turbojets", ""],
  ["88", "KTPA", "TP", "MAATY#", "MAATY AOB 9,000", "", "Turboprops", ""],
  ["88", "KPGD", "", "PIKKR#", "WHITL AOB FL230", "", "", ""],

  // 7.2.2 Sector 51 Knemo (7.2.1: CLT turbojets via PITRW.STOCR#)
  ["51", "KCLT", "", "PITRW STOCR#", "FL350", "52", "Descend upon entering airspace, HO 52", ""],
  ["51", "KRDU", "", "(via GARIC/BDRY)", "FL350", "52", "Descend upon entering airspace, HO 52", ""],

  // 7.3.2 Sector 52 Metta
  ["52", "KCLT", "", "PITRW STOCR#", "PITRW AOB FL310", "", "Turbojets must be cleared via PITRW.STOCR# (7.3.1)", ""],
  ["52", "KRDU", "", "(via GARIC/BDRY)", "FL290", "ZDC", "ZDC BDRY; released for descent to FL240 20 NM from the boundary", ""],

  // 7.5.2 Sector 54 Jekyll
  ["54", "VQQ/NIP/SGJ/HEG", "", "HOTAR#", "BDRY AOB 16,000", "JAX APP", "JAX APP has control for descent to 10,000", "", "JAX TRACON (VQQ, NIP, SGJ, HEG)"],
  ["54", "CRG/NRB", "", "HOTAR#", "BDRY AOB 10,000", "JAX APP", "JAX_APP BDRY", "", "JAX TRACON (CRG, NRB)"],
  ["54", JAX, "", "LUNNI#", "LUNNI @ 8,000", "", "West operations", "", "JAX TRACON"],
  ["54", JAX, "", "LUNNI#", "LUNNI @ 10,000", "", "East operations", "", "JAX TRACON"],
  ["54", "KSAV", "", "", "BDRY @ 10,000", "SAV APP", "SAV APP border", ""],

  // 7.6.2 Sector 71 Florence
  ["71", "KFLO", "", "", "BDRY @ 11,000", "FLO APP", "FLO APP BDRY", ""],
  ["71", "KMYR", "", "", "BDRY @ 11,000", "MYR APP", "MYR APP BDRY", ""],
  ["71", "KSSC", "", "", "BDRY @ 11,000", "SSC APP", "SSC APP BDRY", ""],
  ["71", "KCLT", "", "STOCR#", "Descend via", "", "Assign coordinated direction of arrival", ""],
  ["71", "KCLT", "", "MLLET#", "MLLET @ 12,000", "", "North ops", ""],
  ["71", "KCLT", "", "MLLET#", "MLLET @ 14,000", "", "South ops", ""],
  ["71", "KCLT", "JET", "RASLN#", "RASLN @ 12,000", "", "Turbojets only; north ops", "250 kt"],
  ["71", "KCLT", "JET", "RASLN#", "RASLN @ 14,000", "", "Turbojets only; south ops", "250 kt"],
  ["71", "KCLT", "TP", "RASLN#", "RASLN @ 8,000", "", "Turboprops only; north ops", "250 kt"],
  ["71", "KCLT", "TP", "RASLN#", "RASLN @ 10,000", "", "Turboprops only; south ops", "250 kt"],
  ["71", "RDU+", "JET", "DMSTR# / BUZZY#", "BDRY AOB FL210", "ZDC", "Turbojets only", "", "RDU"],
  ["71", "RDU+", "TP", "DMSTR# / BUZZY#", "BDRY AOB 17,000", "ZDC", "Turboprops only", "", "RDU"],

  // 7.7.2 Sector 72 Columbia
  ["72", "KCAE", "", "", "BDRY @ 11,000", "CAE APP", "CAE APP BDRY", ""],
  ["72", "KCHS", "", "OSPRI#", "TRTLS @ 11,000", "", "", ""],
  ["72", "KNBC", "", "", "BDRY @ 11,000", "73", "Sector 73 BDRY", ""],
  ["72", "KSSC", "", "", "BDRY @ 11,000", "SSC APP", "SSC APP BDRY", ""],
  ["72", "KAGS", "", "STWRT#", "STWRT @ 11,000", "", "", "250 kt"],

  // 7.8.2 Sector 73 Allendale
  ["73", "KCAE", "", "", "BDRY @ 11,000", "CAE APP", "CAE APP BDRY", ""],
  ["73", "KCHS", "", "BAGGY#", "DREWE @ 11,000", "", "", ""],
  ["73", "KNBC", "", "", "BDRY @ 11,000", "", "Sector 73 BDRY", ""],
  ["73", "KSAV", "", "[LOTTS/PLZZZ/SOOOP]", "LOTTS/PLZZZ/SOOOP @ 11,000", "", "", ""],
  ["73", "KAGS", "", "STUGE#", "STUGE AOB 12,000", "", "", "250 kt"],

  // 7.9.2 Sector 74 Charleston
  ["74", "KCAE", "", "", "BDRY @ 11,000", "CAE APP", "CAE APP BDRY", ""],
  ["74", "KCHS", "", "AMYLU#", "CRAWW @ 11,000", "", "", ""],
  ["74", "KFLO", "", "", "BDRY @ 11,000", "FLO APP", "FLO APP BDRY", ""],
  ["74", "KMYR", "", "", "BDRY @ 11,000", "MYR APP", "MYR APP BDRY", ""],
  ["74", "KSSC", "", "", "BDRY @ 11,000", "SSC APP", "SSC APP BDRY", ""],
  ["74", "KFAY", "", "", "BDRY @ 11,000", "FAY APP", "FAY APP BDRY", ""],
  ["74", "KILM", "", "", "BDRY @ 11,000", "ILM APP", "ILM APP BDRY", ""],

  // 8.1.2 Sector 57 St. Johns
  ["57", "KDAB", "", "", "BDRY @ 12,000", "DAB APP", "DAB APP BDRY", ""],
  ["57", "KJAX", "", "POGIE#", "BASSS @ 13,000", "", "", "250 kt"],
  ["57", "KJAX", "", "QUBEN#", "BASSS @ 13,000", "", "", ""],
  ["57", JAX, "", "", "BDRY @ 11,000", "JAX APP", "JAX APP BDRY", "", "JAX TRACON"],

  // 8.2.2 Sector 58 St. Augustine
  ["58", "KDAB", "", "TTHOR#", "Descend via", "", "Released for descent within 10 NM of the States BDRY", ""],
  ["58", "KDAB", "", "(20 NM N of OMN)", "BDRY @ 12,000", "DAB APP", "DAB APP BDRY", ""],
  ["58", "KMCO", "", "GTOUT# / SNFLD#", "Descend via", "", "Released for descent within 10 NM of the States BDRY", ""],
  ["58", "KMCO", "", "[GRDON/WOPNR] ALYNA#", "TIMIE @ 12,000", "", "F11 approval required before using the ALYNA STAR via TIMIE", "250 kt if MCO south"],
  ["58", "KORL/KSFB", "", "TTHOR#", "Descend via", "", "Released for descent within 10 NM of the States BDRY", ""],
  ["58", "KPBI", "", "KENLL CPTAN#", "JOEYY AOB FL280", "", "", ""],
  ["58", "KPBI", "", "JESTR#", "DEBRL AOB FL240", "", "", ""],
  ["58", "KPBI", "", "MLB# / STOOP#", "MLB AOB FL240", "", "", ""],
  ["58", "KTPA/KPIE", "", "DADES#", "NICCK @ 17,000", "F11", "Handoff to F11", ""],

  // 8.3.2 Sector 67 Hunter
  ["67", "KMCO", "", "", "GTOUT#/SNFLD# per flow", "", "Route via the correct STAR per airport configuration", ""],

  // 8.4.2 Sector 68 States
  ["68", "KDAB", "", "", "BDRY AOB FL300 descending to FL260", "", "", ""],
  ["68", "KJAX", "", "LUNNI#", "BENTZ @ FL260", "", "", ""],
  ["68", "KMCO", "", "", "BDRY AOB FL340", "", "Route via the correct STAR (SNFLD#/GTOUT#) for landing direction", ""],
  ["68", "KORL/KSFB", "", "", "BDRY AOB FL300 descending to FL260", "", "", ""],
  ["68", "KSAV", "", "", "FL240 (issued by Green Cove)", "54", "Handoff to Jekyll", ""],
  ["68", "KCLT", "", "STOCR#", "BDRY AOB FL290", "47", "Sector 47 BDRY", ""],

  // 8.5.2 Sector 75 Green Cove
  ["75", "KCHS", "", "", "BDRY AOB FL330", "68", "BDRY with Sector 68", ""],
  ["75", "KSAV", "", "", "BDRY @ FL240", "68", "Sector 68 BDRY; handoff to 68", ""],
  ["75", "KATL", "", "", "AOB FL350 (F11 deps) / FL330 (DAB deps)", "", "F11 complex departures capped at FL350, DAB complex at FL330", ""],

  // 8.6.2 Sector 76 Keystone
  ["76", "KCHS", "", "", "FL350", "75", "Descend upon entering airspace, HO 75", ""],
  ["76", "KATL", "", "", "AOB FL350 (F11 deps) / FL330 (DAB deps)", "", "F11 complex departures capped at FL350, DAB complex at FL330", ""],

  // 9.1.2 Sector 10 Crestview
  ["10", "KPNS", "", "", "BDRY @ 11,000", "PNS APP", "North side of P31", ""],
  ["10", "KTLH", "", "", "BDRY @ 11,000", "TLH APP", "TLH APP BDRY", ""],
  ["10", "KVPS", "", "", "BDRY @ 11,000", "VPS APP", "VPS APP BDRY", ""],
  ["10", "KOZR", "", "", "BDRY @ 11,000", "OZR APP", "OZR APP BDRY", ""],
  ["10", "KMGM", "", "", "BDRY AOB FL230 descending to 11,000", "ZTL", "ZTL BDRY", ""],

  // 9.2.2 Sector 11 Brewton
  ["11", "KDAB/KGNV/KJAX/KSFB", "", "(Over/South of CABLO)", "BDRY AOB FL350", "17/34", "Sectors 17/34 have control for descent 20 NM from the common boundary", ""],
  ["11", "KPNS/KVPS", "", "", "HO 10", "10", "Crestview has control for turns and descents", ""],
  ["11", "KATL", "", "HOBTT# / GNDLF#", "BDRY AOB FL340", "ZTL", "ZTL BDRY; departures west of TLH AOB FL270", ""],
  ["11", GPT, "", "", "BDRY AOB FL300 descending to FL240", "ZHU", "ZHU BDRY", "", "GPT"],
  ["11", "KJAN", "", "", "BDRY AOB FL340", "ZHU", "ZHU BDRY", ""],
  ["11", "KMGM", "", "", "BDRY AOB FL230 descending to 11,000", "10", "Handoff to Crestview for further descent; ZTL BDRY", ""],
  ["11", MSY, "", "SJI / GPT MNSTR#", "BDRY AOB FL320", "ZHU", "ZHU BDRY", "", "MSY / NEW / NBG"],

  // 9.3.2 Sector 12 Albany
  ["12", "KCSG/KMCN", "", "", "BDRY AOB FL230 descending to 11,000", "A80", "A80 BDRY", ""],
  ["12", "KLCQ", "", "", "BDRY AOB 11,000", "", "JAX 29/77/79 BDRY", ""],
  ["12", "KOZR", "", "", "BDRY @ 11,000", "OZR APP", "OZR APP BDRY", ""],
  ["12", "KPAM", "", "", "BDRY @ 11,000", "PAM APP", "PAM APP BDRY", ""],
  ["12", "KTLH", "", "", "BDRY @ 11,000", "TLH APP", "TLH APP BDRY", ""],
  ["12", "KVLD", "", "", "BDRY @ 11,000", "VAD APP", "VAD APP BDRY", ""],
  ["12", "KABY", "", "", "BDRY @ 11,000", "", "Sector 12 BDRY", ""],

  // 9.4.2 Sector 21 Enterprise
  ["21", "KDAB/KGNV/KJAX/KSFB", "", "(Over/South of CABLO)", "BDRY AOB FL350", "17/34", "Sectors 17/34 have control for descent 20 NM from the common boundary", ""],
  ["21", "KATL", "", "HOBTT# / GNDLF#", "BDRY AOB FL340", "ZTL", "ZTL BDRY; departures west of TLH AOB FL270", ""],
  ["21", GPT, "", "", "BDRY AOB FL300 descending to FL240", "11", "ZHU BDRY AOB FL300; descend to FL350, HO 11", "", "GPT"],
  ["21", "KJAN", "", "", "BDRY AOB FL340", "11", "ZHU BDRY AOB FL320; descend to FL350, HO 11", ""],
  ["21", MSY, "", "SJI / GPT MNSTR#", "BDRY AOB FL320", "11", "ZHU BDRY AOB FL320; descend to FL350, HO 11", "", "MSY / NEW / NBG"],

  // 9.5.2 Sector 28 Tallahassee
  ["28", "KLCQ", "", "", "BDRY @ 11,000", "77", "Sector 77 BDRY", ""],
  ["28", "KTLH", "", "", "BDRY @ 11,000", "TLH APP", "TLH APP BDRY", ""],
  ["28", "KVLD", "", "", "BDRY @ 11,000", "VAD APP", "VAD APP BDRY", ""],

  // 9.6.2 Sector 29 Waycross
  ["29", "KJAX", "", "OHDEA#", "OHDEA @ 12,000", "", "", ""],
  ["29", "KLCQ", "", "", "BDRY @ 11,000", "77", "Sector 77 border", ""],
  ["29", "KSAV", "", "", "BDRY @ 11,000", "SAV APP", "SAV APP BDRY", ""],
  ["29", "KTLH", "", "", "BDRY @ 11,000", "TLH APP", "TLH APP BDRY", ""],
  ["29", "KVLD", "", "", "BDRY @ 11,000", "VAD APP", "VAD APP BDRY", ""],
  ["29", "KMCN", "", "", "BDRY AOB FL230 descending to 11,000", "A80", "A80 border", ""],

  // 9.7.2 Sector 30 Nepta
  ["30", "KMCO", "", "PRICY#", "Descend via", "", "ZMA offline only; advise airport ops", ""],
  ["30", MSY, "", "", "BDRY AOB FL320", "ZHU", "ZHU BDRY", "", "MSY complex"],
  ["30", GPT, "", "", "BDRY AOB FL300 descending to FL240", "ZHU", "ZHU BDRY", "", "GPT complex"],
  ["30", TPA, "", "", "BDRY AOB FL330", "ZMA", "ZMA BDRY", "", "TPA complex"],

  // 9.8.2 Sector 31 St. George
  ["31", "KMCO", "", "PRICY#", "Descend via", "30", "ZMA offline only; advise airport ops. Descend FL370, HO 30", ""],
  ["31", MSY, "", "", "BDRY AOB FL320", "30", "ZHU BDRY; descend FL370, HO 30", "", "MSY complex"],
  ["31", GPT, "", "", "BDRY AOB FL300 descending to FL240", "30", "ZHU BDRY; descend FL370, HO 30", "", "GPT complex"],
  ["31", TPA, "", "", "BDRY AOB FL330", "30", "ZMA BDRY; descend FL370, HO 30", "", "TPA complex"],
];

/*
 * General Procedures (Chapter 2, each sector's x.x.1 General Procedures) and the
 * Chapter 3 shelves / corridors, as rules the live view can apply. Most are not
 * crossings: they are releases (one sector has control for turns / descent /
 * climb from another), altitude-for-direction rules between sectors, required
 * routings, and notes.
 *
 * kind:  "release" | "altitude" | "routing" | "note" | "airspace"
 * cross: groups of sectors; the route must cross at least one sector of every
 *        group (e.g. [["14"], ["78"]] = through Cedar Key and Lake City).
 *        pairwise: true = "between any two of these": at least two groups hit
 * artcc: the route must also pass that neighbouring ARTCC
 * dep / arr: ICAO airports (both must hold when both are given)
 * fixes: route must contain one of them (filed or expanded)
 * acft:  "jet" | "tp";  minAlt / maxAlt: filed altitude band in feet
 * parity: {nb, sb} altitude for direction (north/southbound, "odd"/"even"), or
 *         {to, from} relative to `artcc` (ZTL corridors, SOP 3.8)
 * rte:   required routing alternatives (also used by the Preferred routes tab);
 *        rteMode "may" = permitted alternatives, never a flag
 * arrZjx: descent releases: only aircraft landing inside ZJX
 * north: northbound only
 * live:  false = reference only (SOP tables view), not matched to traffic
 */
const CENTRAL = ["16", "17", "32", "33", "34", "85", "86"];
const GULF = ["14", "15", "77", "78", "87", "88"];
const TPA_CX = "KTPA KPIE KMCF KCLW KTPF KSPG KGIF KVDF KZPH KBOW KLAL KSRQ KPCM KBKV KVNC".split(" ");
const F11_CX = "KMCO KORL KSFB KISM KLEE".split(" ");
const MLB_CX = "KMLB KCOF KCOI KTIX KTTS".split(" ");
const odd = { nb: "odd", sb: "even" }, even = { nb: "even", sb: "odd" };

export const GENERAL = [
  // Chapter 2
  { ref: "2.3", kind: "release", sectors: [], live: false, title: "Internal release: 15° turns within 15 NM of an internal boundary",
    text: "All ZJX sectors release control for 15-degree turns on aircraft within 15 NM of the adjacent ZJX internal sector boundary, except as noted under the sector procedures. Applies only between sectors with the same altitude limits." },
  { ref: "2.4", kind: "altitude", sectors: [], live: false, title: "Altitude for direction: Q77/V267",
    text: "West of Q77/V267: northbound EVEN, southbound ODD. East of Q77/V267: northbound ODD, southbound EVEN." },
  { ref: "2.5", kind: "note", sectors: [], live: false, title: "3 NM separation up to FL230",
    text: "Single-site radar adaptation allows 3 NM lateral separation up to and including FL230 inside ZJX's lateral boundaries." },
  { ref: "2.2", kind: "note", sectors: [], live: false, title: "Full data blocks in your area",
    text: "Potential conflicts must be resolved before dropping full data blocks; full data blocks on all aircraft within your area of responsibility." },

  // Chapter 3
  { ref: "3.4", kind: "airspace", sectors: ["30", "66"], live: false, title: "2-way high split: 30 Nepta (135.925) west / 66 Aiken (127.875) east",
    text: "With the high center split two ways, Nepta (30) works the west half and Aiken (66) the east half, split roughly along the Alma / Green Cove line (SOP 3.4 diagram)." },
  { ref: "3.5", kind: "airspace", sectors: ["10", "12", "28"], live: false, title: "Shelves ZTL-ZJX / ZHU-ZJX",
    text: "Delegated to ZJX: SFC-FL230 at the ZHU/ZTL/ZJX corner, the ZJX SFC-FL230 shelf along the ZTL boundary, and SFC-030 at its east end. OZR SFC-100. MOB SFC-090 / P31 100-FL230 next to ZHU." },
  { ref: "3.6", kind: "airspace", sectors: ["66", "72", "71", "74", "35", "52"], live: false, title: "Shelves ZTL-ZJX / ZDC-ZJX",
    text: "Delegated to ZJX FL240-FL280 next to CLT; CLT SFC-160 and 110-160; CAE SFC-100; AGS SFC-100; FAY SFC-100; ILM SFC-100; the area by ZNY/ZWY is delegated to ZJX when W-122 is active." },
  { ref: "3.7", kind: "airspace", sectors: [], live: false, title: "Ultra-low (approach) airspace",
    text: "Approach ceilings under ZJX: CLT SFC-160, CAE/SSC/FAY/ILM/FLO/MYR/CHS/NBC/SAV/AGS SFC-100 (SAV SFC-030 part), A80/CSG and A80/MCN SFC-100, MGM SFC-100, OZR SFC-100 (ZJX 110-FL230 above part), TLH/VLD SFC-100, PAM and VPS SFC-FL230, P31 SFC-100 / SFC-FL230, MOB SFC-100, JAX SFC-150 (JAX SFC-100 / DAB SFC-110 parts), DAB SFC-050 (F11 060-160), F11 SFC-160 (SFC-050 / 090 / 120 / 140 parts), TPA SFC-120 (TPA SFC-030 / F11 040-120 / 040-160 parts)." },
  { ref: "3.8", kind: "altitude", sectors: ["66", "65", "50", "49"], artcc: "ZTL", parity: { to: "odd", from: "even" },
    cross: [["66", "65", "50", "49"]], title: "ZTL-ZJX altitude corridors: to ZTL ODD, from ZTL EVEN",
    text: "Aiken flow: Georgia 34 FL300-FL340 / Spartanburg 32 FL240-FL290, High Rock 28 FL350+ / Charlotte 33 FL240-FL340, Clark Hill 23 FL350+ / Dublin 20 FL240-FL340. Alma flow: Clark Hill 33 FL350+ / Dublin 20 FL240-FL340, Hampton 27 FL350+ / Macon 22 FL240-FL340. ZJX sends ODD altitudes to ZTL and receives EVEN (ZTL-ZJX LOA Attachment C4)." },
  { ref: "3.9", kind: "airspace", sectors: ["14", "88", "16", "17"], live: false, title: "CAMAN climb corridor",
    text: "Climb corridor from Cedar Key / Darbs into Mayo / Perry for CAMAN DTA and TPA complex departures (SOP 3.9 diagram); see 4.1, 4.2, 6.1, 6.6." },

  // 4.1 Mayo, 4.2 Perry, 6.1 Cedar Key, 6.6 Darbs
  { ref: "4.1.1", kind: "release", sectors: ["14", "16"], cross: [["14"], ["16"]], artcc: "ZMA", north: true, title: "Mayo has right turns from Cedar Key on ZMA climbs",
    text: "Mayo has control for turns to the right from Cedar Key for aircraft climbing from ZMA that have been pointed out to Cedar Key." },
  { ref: "4.1.1 / 6.1.1", kind: "routing", sectors: ["14", "16"], fixes: ["OSPRY", "GDUNN"], title: "CAMAN OSPRY/GDUNN departures: not past GDUNN",
    text: "CAMAN DTA departures filed via the OSPRY DP / GDUNN must not be cleared past GDUNN." },
  { ref: "4.1.1 / 4.7.1 / 6.4.1 / 6.5.1", kind: "altitude", sectors: [...CENTRAL, ...GULF], cross: [CENTRAL, GULF], parity: even,
    title: "Central ↔ Gulf: northbound EVEN, southbound ODD", text: "Aircraft operating between the Central and Gulf area sectors must be cleared northbound at EVEN altitudes and southbound at ODD altitudes." },
  { ref: "4.1.1 / 4.2.1", kind: "release", sectors: ["14", "88", "16", "17"], cross: [["14", "88"], ["16", "17"]], dep: TPA_CX,
    title: "TPA / CAMAN departures: turns released to Mayo/Perry in the climb corridor",
    text: "CAMAN DTA and TPA complex departures are released for turns to Mayo / Perry from Cedar Key / Darbs within the climb corridor. For CAMAN DTA departures Cedar Key coordinates with Darbs; Mayo / Perry coordinate if their actions put the aircraft into another protected airspace." },
  { ref: "4.2.1 / 6.6.1", kind: "release", sectors: ["88", "17"], cross: [["88"], ["17"]], dep: TPA_CX, minAlt: 25000, title: "Darbs → Perry: FL240 traffic filed higher released for climb",
    text: "Aircraft at FL240 filed for a higher altitude are released for climbs from Darbs to Perry within the climb corridor." },
  { ref: "6.1.1", kind: "routing", sectors: ["14", "16"], cross: [["14"], ["16"]], dep: TPA_CX, title: "CAMAN South DTA: to Mayo on course or on a heading in the corridor",
    text: "Cedar Key must deliver CAMAN South DTA traffic to Mayo on course within the climb corridor or on a heading within it; headings go in the fourth line of the data block." },
  { ref: "6.1.1", kind: "release", sectors: ["14", "78"], cross: [["14"], ["78"]], dep: TPA_CX, title: "Lake City has turns and climbs from Cedar Key",
    text: "The Lake City sector has control for turns and climbs from the Cedar Key sector." },
  { ref: "6.1.1 / 6.2.1", kind: "altitude", sectors: ["77", "14", "15"], cross: [["77"], ["14"], ["15"]], parity: even, pairwise: true,
    title: "Taylor / Cedar Key / Ocala: northbound EVEN, southbound ODD", text: "Aircraft operating between the Taylor / Cedar Key / Ocala sectors must be cleared northbound at EVEN altitudes and southbound at ODD altitudes." },

  // 4.3 Ozark, 4.6 Micanopy, 4.7 Zephyr / 8.6 Keystone
  { ref: "4.3.1", kind: "note", sectors: ["32"], cross: [["32"]], arr: [...TPA_CX, ...F11_CX], title: "Ozark: descend TPA / F11 arrivals early, hand to the high sector",
    text: "Ozark should descend traffic landing the TPA / F11 terminal areas as soon as practicable and hand off to the appropriate high sector." },
  { ref: "4.6.1", kind: "release", sectors: ["21", "85"], cross: [["21"], ["85"]], arr: "KFMY KRSW KAPF KMKY KPGD".split(" "), title: "Micanopy has turns and descent from Enterprise",
    text: "Micanopy has control for turns and descents from Enterprise for all aircraft landing FMY / RSW / APF / MKY / PGD." },
  { ref: "4.7.1 / 8.6.1", kind: "altitude", sectors: ["16", "86", "75", "76"], cross: [["16", "86"], ["75", "76"]], title: "Mayo/Zephyr → Green Cove/Keystone: at or climbing to EVEN; South area has right turns 20 NM out",
    text: "Mayo / Zephyr must deliver aircraft to Green Cove / Keystone at or climbing to an even altitude. The South area has control from Mayo / Zephyr for right turns on these aircraft 20 NM from the Central / South area boundary." },

  // 5.x East
  { ref: "5.1.1 / 5.2.1 / 8.3.1 / 8.4.1", kind: "release", sectors: ["47", "48", "68", "67"], cross: [["47", "48"], ["68", "67"]], title: "States/Hunter have turns from Summer/Georgetown south of CHS",
    text: "The States / Hunter sectors have control for turns from the Summer / Georgetown sectors south of CHS." },
  { ref: "5.1.1 / 5.2.1 / 5.5.1 / 8.4.1", kind: "routing", sectors: ["47", "48", "65", "68"], cross: [["47", "48", "65", "68"]], arr: ["KMCO"], title: "MCO: STAR for landing direction (SNFLD# / GTOUT#)",
    text: "To the extent possible, aircraft landing MCO are routed via the correct STAR (SNFLD# / GTOUT#) for landing direction." },
  { ref: "5.3.1 / 5.4.1 / 6.4.1 / 6.5.1 / 8.5.1", kind: "altitude", sectors: ["75", "76", "50", "49", "78", "87"], cross: [["75", "76"], ["50", "49"], ["78", "87"]], parity: odd, pairwise: true,
    title: "Green Cove/Keystone ↔ Alma/Moultrie ↔ Lake City/Lawtey: northbound ODD, southbound EVEN",
    text: "Aircraft operating between the Green Cove / Keystone, Alma / Moultrie and Lake City / Lawtey sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "5.3.1 / 5.4.1 / 5.5.1 / 5.6.1", kind: "altitude", sectors: ["66", "65", "50", "49"], cross: [["66", "65"], ["50", "49"]], parity: odd,
    title: "Aiken/Ridgeway ↔ Alma/Moultrie: northbound ODD, southbound EVEN", text: "Aircraft operating between the Aiken / Ridgeway and Alma / Moultrie sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "5.3.1 / 5.4.1", kind: "routing", sectors: ["49", "50"], cross: [["49", "50"]], arr: ["KATL"], title: "ATL: advertised directional STAR",
    text: "To the extent practical, ZJX routes aircraft landing ATL via the advertised directional STAR." },
  { ref: "5.4.1", kind: "release", sectors: ["50", "78"], cross: [["50"], ["78"]], arr: F11_CX, title: "Alma → Lake City: 7 MIT; turns and descent released 15 NM out",
    text: "Alma provides Lake City 7 miles in trail regardless of altitude, and releases turns and descent within 15 NM of the boundary, on aircraft landing within the F11 complex." },
  { ref: "5.5.1", kind: "routing", sectors: ["65", "66"], cross: [["65", "66"]], arr: ["KRDU"], rte: ["DMSTR#", "BUZZY#"], title: "RDU: DMSTR# (RNAV) or BUZZY#",
    text: "Aiken / Ridgeway must clear aircraft landing the RDU complex via the DMSTR (RNAV) or BUZZY STAR, as appropriate." },
  { ref: "5.5.1 / 5.6.1 / 8.3.1 / 8.4.1", kind: "release", sectors: ["66", "65", "68", "67"], cross: [["66", "65"], ["68", "67"]], title: "States/Hunter have turns from Aiken/Ridgeway 20 NM north of the boundary",
    text: "The States / Hunter sectors have control for turns from the Aiken / Ridgeway sectors 20 NM north of the common sector boundary." },
  { ref: "5.6.1 / 7.7.1", kind: "release", sectors: ["72", "66"], cross: [["72"], ["66"]], dep: ["KCLT"], title: "CLT departures: Aiken has speed (SIDs) and direct MAVRC (BEAVY) from Columbia",
    text: "Aiken has control for speed increase from Columbia on CLT departures established on SIDs, and for turns direct MAVRC on CLT departures on the BEAVY SID." },

  // 6.2 Ocala, 6.3 Taylor
  { ref: "6.2.1", kind: "release", sectors: ["14", "15"], cross: [["14"], ["15"]], arr: ["KGNV"], title: "Ocala has descent on contact from Cedar Key (GNV)",
    text: "The Ocala sector has control for descent on contact from Cedar Key for aircraft landing GNV." },
  { ref: "6.2.1 / 8.1.1", kind: "altitude", sectors: ["15", "57"], cross: [["15"], ["57"]], parity: odd, title: "Ocala ↔ St. Johns: northbound ODD, southbound EVEN",
    text: "Aircraft operating between the Ocala and St. Johns sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "6.3.1 / 9.5.1 / 9.6.1", kind: "altitude", sectors: ["77", "29", "28", "14", "15"], cross: [["77"], ["29", "28", "14", "15"]], parity: even,
    title: "Taylor ↔ Waycross/Tallahassee/Cedar Key/Ocala: northbound EVEN, southbound ODD",
    text: "Aircraft operating between Taylor and the Waycross / Baxly / Tallahassee / Cedar Key / Ocala sectors must be cleared northbound at EVEN and southbound at ODD altitudes (Tallahassee: JAX APP complex arrivals excluded)." },

  // 7.x North
  { ref: "7.1.1 / 7.2.1", kind: "note", sectors: ["35", "51"], live: false, title: "Holding at HADWN near the oceanic corridor",
    text: "A published hold at HADWN may be used near the oceanic corridor. Use extreme caution: HADWN is near AR3, G446, Y232 and Y234; aircraft in the hold at the same altitude, or outside its protected area, can lose separation." },
  { ref: "7.2.1 / 7.3.1", kind: "routing", sectors: ["51", "52"], cross: [["51", "52"]], arr: ["KCLT"], acft: "jet", rte: ["PITRW STOCR#"], title: "CLT turbojets: PITRW transition, STOCR#",
    text: "Turbojets landing CLT must be cleared via the PITRW transition and STOCR STAR, and not cleared to intercept the STAR beyond PITRW without prior coordination with sector 47." },
  { ref: "7.4.1 / 7.5.1 / 7.6.1 / 9.6.1", kind: "altitude", sectors: ["29", "53", "54"], cross: [["29"], ["53", "54"]], parity: odd,
    title: "Waycross ↔ Brunswick/Jekyll (west of V267): northbound ODD, southbound EVEN",
    text: "Aircraft operating between the Baxly / Waycross and Brunswick / Jekyll sectors west of the eastern edge of V267 must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "7.5.1 / 7.6.1 / 7.8.1", kind: "altitude", sectors: ["73", "53", "54"], cross: [["73"], ["53", "54"]], parity: odd, title: "Allendale ↔ Brunswick/Jekyll: northbound ODD, southbound EVEN",
    text: "Traffic between the Allendale and Brunswick / Jekyll sectors must be northbound at ODD and southbound at EVEN altitudes." },
  { ref: "7.5.1 / 7.6.1", kind: "altitude", sectors: ["57", "58", "54"], cross: [["57", "58"], ["54"]], parity: odd, title: "St. Johns/St. Augustine ↔ Jekyll: northbound ODD, southbound EVEN",
    text: "Aircraft operating between the St. Johns / St. Augustine and Jekyll sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "7.5.1", kind: "note", sectors: ["54"], live: false, title: "Jekyll: 10,000-FL230, JAX and SAV TRACON traffic",
    text: "Jekyll is a low sector from 10,000 to FL230 and primarily works traffic landing within the JAX and SAV TRACONs." },
  { ref: "7.8.1", kind: "altitude", sectors: ["73"], cross: [["73"]], fixes: ["V37"], parity: odd, title: "V37: northbound ODD, southbound EVEN",
    text: "Traffic filed on V37 must be northbound at ODD and southbound at EVEN altitudes." },
  { ref: "7.9.1", kind: "routing", sectors: ["47", "74"], cross: [["47"]], arr: ["KSAV", "KSVN"], rte: ["CHS LGRHD SOOOP"], title: "SAV/SVN: CHS..LGRHD..SOOOP, 20 NM out of CHS @ FL240",
    text: "Summer must clear aircraft landing SAV and SVN via CHS..LGRHD..SOOOP direct destination, to cross 20 NM out of CHS at FL240, and normally hands off to Charleston low for further descent." },

  // 8.x South
  { ref: "8.1.1 / 8.2.1", kind: "routing", sectors: ["57", "58", "54"], cross: [["57", "58"]], arr: ["KSSI", "KBQK"], title: "SSI/BQK/09J arrivals to JAX APP before the Jekyll boundary",
    text: "St. Johns / St. Augustine must deliver SSI, BQK and 09J arrivals to JAX APP prior to the Jekyll sector boundary." },
  { ref: "8.1.1 / 8.5.1", kind: "routing", sectors: ["57", "75", "15"], cross: [["57", "75"]], title: "Northbound from St. Johns / Green Cove: remain clear of Ocala",
    text: "Northbound aircraft from the St. Johns and Green Cove sectors must be routed to remain clear of the Ocala sector.", north: true },
  { ref: "8.1.1", kind: "altitude", sectors: ["57", "58", "53", "15"], cross: [["57"], ["58", "53", "15"]], parity: odd, title: "St. Johns ↔ St. Augustine/Brunswick/Ocala: northbound ODD, southbound EVEN",
    text: "Aircraft operating between St. Johns and the St. Augustine, Brunswick and Ocala sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "8.2.1", kind: "release", sectors: ["68", "58"], cross: [["68"], ["58"]], arrZjx: true, title: "St. Augustine has descent 10 NM north of the States boundary",
    text: "The St. Augustine sector has control for descent 10 NM north of the States / St. Augustine sector boundary." },
  { ref: "8.2.1 / 8.5.1", kind: "altitude", sectors: ["58", "57", "54", "68", "75"], cross: [["58"], ["57"], ["54"], ["68"], ["75"]], parity: odd, pairwise: true,
    title: "St. Augustine/St. Johns/Jekyll/States/Green Cove: northbound ODD, southbound EVEN",
    text: "Aircraft operating between the St. Augustine / St. Johns / Jekyll / States / Green Cove sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "8.3.1", kind: "note", sectors: ["67", "68"], cross: [["67"]], arr: [...F11_CX, ...MLB_CX], title: "Hunter: point F11/MLB traffic out to States; in trail of overflights AOA FL340",
    text: "Hunter points out F11 / MLB complex traffic to States and keeps arrival traffic in trail of overflights at or above FL340 and all other MCO / MLB landing traffic." },
  { ref: "8.3.1 / 8.4.1 / 8.6.1", kind: "release", sectors: ["58", "75", "76", "68", "67"], cross: [["58", "75", "76"], ["68", "67"]], title: "States/Hunter may turn St. Augustine/Green Cove/Keystone traffic east",
    text: "The States / Hunter sectors may turn aircraft from the St. Augustine / Green Cove / Keystone sectors to the east, with reference to any active portions of the warning areas." },
  { ref: "8.3.1", kind: "altitude", sectors: ["76", "67"], cross: [["76"], ["67"]], parity: odd, title: "Keystone ↔ Hunter: northbound ODD, southbound EVEN",
    text: "Aircraft operating between the Keystone and Hunter sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },
  { ref: "8.6.1", kind: "altitude", sectors: ["76", "50", "49", "68", "67", "78", "87"], cross: [["76"], ["50", "49", "68", "67", "78", "87"]], parity: odd,
    title: "Keystone ↔ Alma/Moultrie, States/Hunter, Lake City/Lawtey: northbound ODD, southbound EVEN",
    text: "Aircraft operating between Keystone and the Alma / Moultrie, States / Hunter and Lake City / Lawtey sectors must be cleared northbound at ODD and southbound at EVEN altitudes." },

  // 9.x West
  { ref: "9.1.1", kind: "routing", sectors: ["10"], cross: [["10"]], arr: ["KISM", "KORL"], acft: "jet", maxAlt: 23000, rteMode: "may",
    rte: ["BITTE JAFAR#", "CTY OCF LEESE#", "BAYNE PRICY#", "PIE MINEE#"], title: "ZJX turbojet departures AOB FL230 to ISM/ORL: JAFAR#, LEESE#, PRICY# or MINEE#",
    text: "Turbojets departing ZJX airports, AOB FL230, landing ISM / ORL may be routed BITTE.JAFAR STAR / CTY..OCF.LEESE STAR, or via BAYNE.PRICY STAR / PIE.MINEE STAR." },
  { ref: "9.1.1", kind: "routing", sectors: ["10"], cross: [["10"]], arr: ["KMCO"], acft: "jet", maxAlt: 23000, rteMode: "may",
    rte: ["JAMIZ GRNCH#", "CTY OCF LEESE#", "BAYNE PRICY#", "PIE MINEE#"], title: "ZJX turbojet departures AOB FL230 to MCO: GRNCH#, LEESE#, PRICY# or MINEE#",
    text: "Turbojets departing ZJX airports, AOB FL230, landing MCO may be routed via JAMIZ.GRNCH STAR / CTY..OCF.LEESE STAR, or via BAYNE.PRICY STAR / PIE.MINEE STAR." },
  { ref: "9.2.1 / 9.4.1", kind: "release", sectors: ["11", "21", "34", "17"], cross: [["11", "21"], ["34", "17"]], arrZjx: true, title: "Seminole/Perry have descent 20 NM from the Brewton/Enterprise boundary",
    text: "The Seminole and Perry sectors have control for descent on aircraft 20 NM from the common boundary." },
  { ref: "9.3.1", kind: "note", sectors: ["12"], dep: ["KABY"], title: "ABY departures: cleared as filed, initial altitude at least 3,000",
    text: "Aircraft departing ABY are cleared as filed and assigned an initial altitude of at least 3,000 feet." },
  { ref: "9.3.1 / 9.6.1", kind: "airspace", sectors: ["29", "12"], live: false, title: "Waycross takes VAD RAPCON when it is closed",
    text: "The Waycross sector assumes control of the VAD RAPCON when it is closed." },
  { ref: "9.5.1", kind: "release", sectors: ["88", "28"], cross: [["88"], ["28"]], arr: ["KTLH"], title: "Tallahassee has descent on TLH arrivals from Darbs at the SFC-100 boundary",
    text: "The Tallahassee sector has control for descent on TLH arrival traffic from the Darbs sector at the (SFC-100) Tallahassee / Darbs sector southern boundary." },
  { ref: "9.7.1 / 9.8.1", kind: "release", sectors: ["30", "31", "17"], cross: [["30", "31"], ["17"]], title: "Perry has turns and descent on aircraft from Nepta/St. George",
    text: "The Perry sector has control for turns and descent on aircraft entering the sector from the Nepta / St. George sectors." },
];
