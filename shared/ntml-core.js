/*
 * VATFLOW NTML: text formats, lists and views (NTML Reference Guide R11).
 *
 * ONE FILE, TWO COPIES: vatflow/shared/ntml-core.js and vatflow-hub/ntml-core.js. Keep them identical.
 *
 * Renders the Log text of every entry kind in the guide's formats (Exhibits 6-1, 6-15, 7-1, 8-x), the
 * RSTN third line (REQ / APVD hhmm/DCC:pos/OI / (OV: ...)), the Pending rows with their approval icons,
 * the facility Log, panel validation messages (verbatim from the guide's ERROR popups), and the list of
 * approved / cancelled restrictions that the hub serves at GET /hub/ntml/active (the KUSA hub sends
 * those to the EDST as GI).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./ntml-engine.js"));
  else root.NtmlCore = factory(root.NtmlEngine);
})(typeof self !== "undefined" ? self : this, function (E) {
  "use strict";

  // ---------------------------------------------------------------- lists (guide tables / exhibits)
  var TABS = ["Misc", "RSTN", "MRSTN", "Delay", "RWY", "Sum", "EQ", "Log", "MyEntry", "SISO", "ICE", "SWAP",
    "Count", "PIREP", "MA", "Telcon", "INFO", "SUA", "Pending"];
  var CAUSES = {
    "WX": ["Thunderstorms", "Low Visibility", "Low Ceilings", "Low Ceiling/Visibility", "Rain", "Snow/Ice", "Wind",
      "Fog", "Hail", "Icing", "Turbulence", "Runway Treatment"],
    "VOL": ["Volume", "Arrival Demand", "Departure Demand", "Multi-taxi", "Compacted Demand", "Sector Volume"],
    "EQ": ["FAA", "Non-FAA"],
    "RWY": ["Construction", "Rwy Change - Operational Advantage", "Disabled Aircraft", "Runway Configuration", "Snow Removal"],
    "OTHER": ["VIP Movement", "Bird Strike", "Military Operations", "Security", "Space Launch", "Airshow", "Other"],
    "TM Initiatives": ["ESP", "MIT/MINIT", "SWAP", "GDP", "GS", "AFP", "Reroute"],
  };
  var QUALIFIERS = ["NONE", "AS ONE", "PER STREAM", "PER AIRPORT", "PER FIX", "PER STRAT", "EACH", "SINGLE STREAM",
    "NO STACK", "NO PARALLEL", "RALT", "RSPD", "ALLS", "TURBOJETS", "HEAVY JETS", "B757/HVY", "CAT I", "CAT II", "CAT III"];
  var RTYPE_LABEL = { MIT: "MIT", MINIT: "MINIT", STOP: "STOP", DSP: "DSP", APREQ: "APREQ", TBM: "TBM", TXT: "TXT" };
  var MISC_TYPES = ["General", "Reroute", "QAR", "Emergency", "Metering", "Weather", "Security", "User Comment", "VIP"];
  var MISC_ABBR = { General: "GEN", Reroute: "RRTE", QAR: "QAR", Emergency: "EMRG", Metering: "MTR", Weather: "WX",
    Security: "SEC", "User Comment": "CMNT", VIP: "VIP" };
  var WX_COND = ["VMC", "LVMC", "IMC", "LIMC"];
  var AAR_ADJ = [["Closed Runways/Taxiways", "CLSD RWY/TWY"], ["Airport Surface Congestion", "SFC CGSTN"],
    ["Equipment Outages", "EQ"], ["Fleet Mix", "Fleet Mix"], ["Sunrise/Sunset", "SR/SS"], ["Crosswind/Tailwind", "XW-TLWD"],
    ["Braking Action", "BA"], ["LAHSO", "LAHSO"], ["Airspace Acceptance/Limitation", "ASP ACPT/LTD"],
    ["Availability of 2 1/2 miles on Final", "2 1/2 MI FA"], ["", ""], ["OTHER", "OTHER"]];
  var RWY_COLORS = ["MAGENTA", "GOLD", "BROWN", "BLACK", "CYAN", "YELLOW-GREEN", "BLUE"];
  var OUTAGE_TYPES = ["Automation", "Communication", "Navigation", "Power", "Surveillance", "Telephony", "Other"];
  var OCL_TYPES = ["ATC Alert", "ATC Temporary Tower", "ATC Zero", "ATC VFR Tower"];
  var TURB = ["", "NEG", "SMTH-LGT", "LGT", "LGT CHOP", "LGT-MOD", "MOD", "MOD CHOP", "MOD-SEV", "SEV", "EXTRM"];
  var ICING = ["", "NEG", "TRACE", "TRACE-LGT", "LGT", "LGT-MOD", "MOD", "MOD-SEV", "SEV"];
  var TELCON = {
    Centers: ["CZM", "CZQ", "CZU", "CZV", "CZY", "EURC", "ZAB", "ZAN", "ZAU", "ZBW", "ZDC", "ZDV", "ZFW", "ZHU", "ZID",
      "ZJX", "ZKC", "ZLA", "ZLC", "ZMA", "ZME", "ZMP", "ZNY", "ZOA", "ZOB", "ZSE", "ZSU", "ZTL", "YOW"],
    TRACONs: ["A80", "A90", "CVG", "D01", "D10", "D21", "MIA", "MSP", "N90", "NCT", "C90", "PCT", "PHL", "PHX", "SCT", "S46", "S56"],
    Towers: ["DFW", "EWR", "JFK", "LAX", "LGA", "ORD", "SFO", "STL"],
    Airlines: ["AAL", "ABX", "ACA", "AMT", "ASA", "ASH", "AWE", "AWI", "BTA", "CAA", "CHQ", "COA", "COM", "DAL", "DHL",
      "EJA", "FDX", "FAL", "GPS", "IDE", "JBU", "JZA", "LOF", "LXJ", "MDW", "MEP", "NKS", "NWA", "PDT", "SKW", "SWA",
      "SYM", "SYX", "TRS", "UAL", "UPS", "USA"],
    "Airport Authorities": ["DTW", "EWR", "IAD", "JFK", "LGA", "MSP", "ORD", "STL"],
    Regions: ["AAL", "ACE", "AEA", "AGL", "ANE", "ANM", "ASO", "ASW", "AWA"],
  };
  var TELCON_REASONS = ["Planning Telcon", "Severe Weather", "Winter Weather", "Equipment Outage", "Airport Construction",
    "Special Event", "VIP Movement", "Reroute Coordination"];
  var EXT_FACS = ["DCC", "ZAB", "ZAN", "ZAU", "ZBW", "ZDC", "ZDV", "ZFW", "ZHN", "ZHU", "ZID", "ZJX", "ZKC", "ZLA",
    "ZLC", "ZMA", "ZME", "ZMP", "ZNY", "ZOA", "ZOB", "ZSE", "ZSU", "ZTL", "FAC1", "FAC2"];
  var ESIS_AREAS = ["AREA1", "AREA2", "AREA3", "AREA4", "AREA5", "AREA6", "AREA7", "AREA8", "AREA9", "ESIS2", "ESIS1"];
  var INT_POS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "INT1", "INT2"];
  /** Log filter names (Configure Filters dialog, Exhibit 6-4). */
  var FILTERS = ["ADVZY", "Count", "Delay", "EQ", "GDP", "GStop", "ICE", "MA", "Misc", "PIREP", "RSTN-ALL",
    "- Arrival", "- Departure", "- En Route", "- TXT", "RWY", "SISO", "SUA", "Sum", "SWAP", "Telcon"];
  /** Subscription types ([FAC] NOTIFY|APPROVE: TYPES, 4.x). */
  var SUB_TYPES = ["RSTN", "STOP", "EDCT", "OTHER", "ICE", "DLY", "EQ", "RWY", "SWAP", "SRSTN", "SUM", "PIREP", "SUA"];

  // ---------------------------------------------------------------- time
  var MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  var Mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function hhmm(ms) { if (!ms) return ""; var d = new Date(ms); return p2(d.getUTCHours()) + p2(d.getUTCMinutes()); }
  /** "04 Nov 2008 1926" (title bar). */
  function titleTime(ms) { var d = new Date(ms); return p2(d.getUTCDate()) + " " + Mon[d.getUTCMonth()] + " " + d.getUTCFullYear() + " " + hhmm(ms); }
  /** "NOV 04, 2008" (date fields). */
  function dateField(ms) { var d = new Date(ms); return MON[d.getUTCMonth()] + " " + p2(d.getUTCDate()) + ", " + d.getUTCFullYear(); }
  /** "Apr 14, 2009" (EQ text). */
  function dateMixed(ms) { var d = new Date(ms); return Mon[d.getUTCMonth()] + " " + p2(d.getUTCDate()) + ", " + d.getUTCFullYear(); }
  /** "11 04 2008" (SWAP text, restriction key). */
  function dateNum(ms) { var d = new Date(ms); return p2(d.getUTCMonth() + 1) + " " + p2(d.getUTCDate()) + " " + d.getUTCFullYear(); }
  function sameDay(a, b) { return Math.floor(a / 864e5) === Math.floor(b / 864e5); }
  /**
   * A typed UTC time "hhmm" -> ms, on the day of `base` (or the next day when `after` is given and it would not be
   * after it: "End Date defaults to the next day if end time >= 0000 and <= start time").
   */
  function parseHhmm(s, base, after) {
    s = String(s || "").trim();
    if (!/^\d{4}$/.test(s)) return null;
    var h = +s.slice(0, 2), m = +s.slice(2);
    if (h > 23 || m > 59) return null;
    var d = new Date(base); d.setUTCHours(h, m, 0, 0);
    var t = d.getTime();
    if (after != null && t <= after) t += 864e5;
    return t;
  }

  // ---------------------------------------------------------------- helpers
  function s(v) { return v == null ? "" : String(v).trim(); }
  function U(v) { return s(v).toUpperCase(); }
  function slash(v) { return s(v).split(/[\/,\s]+/).filter(Boolean).map(function (x) { return x.toUpperCase(); }).join("/"); }
  function quals(f) {
    var q = Array.isArray(f.qual) ? f.qual : s(f.qual).split("/");
    return q.map(U).filter(function (x) { return x && x !== "NONE"; });
  }
  function causeText(c) { return s(c); }
  function acText(ac) {
    ac = U(ac);
    if (!ac || ac === "ALL") return "";
    if (ac === "JET") return "JETS";
    if (ac === "PROP") return "PROPS";
    return ac;
  }
  function dirWord(d, type) {
    d = U(d) || defaultDir(type);
    return d === "A" ? "Arivl" : d === "D" ? "Dept" : d === "E" ? "EnRte" : "";
  }
  /** Restriction En Route / Departure / Arrival default (6.3.2.1 step 12). */
  function defaultDir(type) {
    if (type === "STOP" || type === "APREQ" || type === "DSP") return "D";
    if (type === "TBM") return "A";
    if (type === "TXT") return "";
    return "E";
  }
  function rangeText(e) {
    return hhmm(e.startAt) + "-" + (e.ufa ? "UFA" : hhmm(e.endAt));
  }

  // ---------------------------------------------------------------- RSTN
  /** Line 1 of a restriction, e.g. "ORD Arivl via WOODS 30 Mit JETS" or "STOP: ZTL to ATL via WHITE". */
  function rstnLine1(e) {
    var f = e.f || {}, t = f.type || "MIT";
    var apt = slash(f.apt), via = slash(f.via), loc = slash(f.loc);
    var parts = [];
    if (t === "STOP") {
      parts.push("STOP: " + (e.prov || []).join("/") + " to " + (apt || "ALL"));
      if (via) parts.push("via " + via);
    } else {
      if (apt) parts.push(apt);
      var dw = dirWord(f.dir, t);
      if (dw) parts.push(dw);
      if (via) parts.push("via " + via);
      if (t === "MIT" || t === "MINIT") {
        var v = s(f.value);
        if (v !== "" && v !== "0") parts.push(v + " " + (t === "MIT" ? "Mit" : "Minit"));
      } else if (t === "TXT") {
        // the Text field carries the restriction
      } else parts.push(t);
    }
    if (loc) parts.push("at " + loc);
    var ac = acText(f.ac);
    if (ac) parts.push(ac);
    if (s(f.alt)) parts.push((U(f.altOp) || "AT") + " " + (/^\d+$/.test(s(f.alt)) ? "FL" + p3(f.alt) : U(f.alt)));
    if (s(f.spd)) parts.push("SPD: " + s(f.spd) + " kts");
    quals(f).forEach(function (q) { parts.push(q); });
    if (s(f.excl)) parts.push("EXCL:" + U(f.excl));
    if (t === "TXT" && s(f.remarks)) parts.push(s(f.remarks));
    return parts.join(" ");
  }
  function p3(n) { n = String(+n); while (n.length < 3) n = "0" + n; return n; }
  /** Line 2: "1700-1900, WX:Thunderstorms," */
  function rstnLine2(e) {
    var f = e.f || {};
    var out = rangeText(e);
    if (s(f.cause)) out += ", " + causeText(f.cause) + ",";
    if (f.type !== "TXT" && s(f.remarks)) out += " " + s(f.remarks);
    return out;
  }
  function aprvText(a) {
    if (!a) return "";
    return hhmm(a.at) + "/" + a.fac + ":" + (a.pos || "") + "/" + (a.oi || "");
  }
  /** The status word(s) after "RSTN:" / "STOP:" / "TBM:". */
  function rstnStatus(e) {
    var st = e.st, out = "";
    if (st === "coord") out = e.appr ? "REQ" : "";
    else if (st === "apvd") {
      if (e.byDcc) out = "";
      else if (e.appr) out = (e.dccOf ? "MOD " : "APVD ") + aprvText(e.aprv);
      else out = e.f && (e.f.type === "STOP" || e.f.type === "TBM") ? "APVD" : "";
    } else if (st === "dis") out = aprvText(e.aprv);
    else if (st === "direct") out = e.f && (e.f.type === "STOP" || e.f.type === "TBM") ? "APVD" : "";
    if (e.ov && e.ov.length) out += (out ? " " : "") + "(OV: " + e.ov.join("/") + ")";
    return out;
  }
  /** Line 3: "ZDC:ZAU, RSTN: REQ" (a severe weather reroute restriction reads "SVR WX RSTN:"). */
  function rstnLine3(e) {
    var f = e.f || {};
    var label = f.type === "STOP" ? "STOP" : f.type === "TBM" ? "TBM" : (f.svr ? "SVR WX RSTN" : "RSTN");
    var st = rstnStatus(e);
    var out = (e.req || e.fac) + ":" + (e.prov || []).join("/") + ", " + label + ":" + (st ? " " + st : "");
    if (e.passbackOf) out += " " + e.req + " Passback";
    return out;
  }
  /** Restriction key, as in the popups: "ZDC/ZAU/WOODS 1700 ORD JETS" (date added when not today). */
  function rstnKey(e, now) {
    var f = e.f || {};
    var when = (now && !sameDay(e.startAt, now) ? dateNum(e.startAt) + " " : "") + hhmm(e.startAt);
    return [e.req + "/" + (e.prov || []).join("/") + "/" + (slash(f.via) || "-"), when, slash(f.apt), U(f.ac) || "ALL"]
      .filter(Boolean).join(" ");
  }

  // ---------------------------------------------------------------- other kinds
  function delayText(e) {
    var f = e.f || {}, d = U(f.dtype) || "A";
    var code = d === "A" ? "A/D" : d === "D" ? "D/D" : "E/D";
    var fac = U(f.fac) || e.fac, apt = U(f.apt);
    var rows = (Array.isArray(f.rows) ? f.rows : []).filter(function (r) { return r && (s(r.len) || s(r.time)); });
    var at = function (r) { return s(r.time) || hhmm(e.at); };
    if (!rows.length) return [fac + " " + code + (apt ? " to " + apt : "")];
    var first = rows[0], sign = function (r) { return r.sign === "-" ? "-" : "+"; };
    var cause = s(f.cause) ? " " + s(f.cause) : "";
    var rmk = s(f.remarks) ? " " + s(f.remarks) : "";
    if (/^hold/i.test(s(first.len))) {
      if (sign(first) === "-") return [fac + " Out of Holding to " + apt + " at " + at(first) + cause + rmk];
      var rest = rows.slice(1).map(function (r) { return sign(r) + s(r.len) + "/" + at(r) + (s(r.n) ? "/" + s(r.n) + " ACFT" : ""); });
      return [fac + " Holding to " + apt + " at " + at(first) + (rest.length ? ", " + code + " " + rest.join(", ") : "") + cause + rmk];
    }
    var items = rows.map(function (r) { return sign(r) + s(r.len) + "/" + at(r) + (s(r.n) ? "/" + s(r.n) + " ACFT" : ""); });
    if (sign(first) === "-" || s(first.len) === "0") {
      var who = d === "D" ? (apt || fac) : apt || fac;
      return [who + " Out of " + code + " at " + at(first) + ", " + items.join(", ") + cause + rmk];
    }
    if (d === "D") return [(apt || fac) + " " + code + ", " + items.join(", ") + cause + rmk];
    return [fac + " " + code + " to " + apt + ", " + items.join(", ") + cause + rmk];
  }
  function adjFull(a) {
    a = s(a);
    for (var i = 0; i < AAR_ADJ.length; i++) if (AAR_ADJ[i][1] === a || AAR_ADJ[i][0] === a) return AAR_ADJ[i][0];
    return a;
  }
  /** "ATL VMC ARR:08L/09R/10 DEP:27L AAR(Strat/Dyn):126/126 ADR:120  (updated at 1613 by ZTL)" */
  function rwyText(e) {
    var f = e.f || {};
    var t = U(f.apt) + " " + (U(f.wx) || "VMC");
    if (s(f.arr)) t += " ARR:" + s(f.arr);
    if (s(f.dep)) t += " DEP:" + s(f.dep);
    // No National Runway File here: without a Strat AAR the Dyn AAR stands for both.
    if (s(f.arr)) t += " AAR(Strat/Dyn):" + (s(f.strat) || s(f.dyn)) + "/" + (s(f.dyn) || s(f.strat));
    if (s(f.adj)) t += " ADJ:" + adjFull(f.adj);
    if (s(f.dep) && s(f.adr)) t += " ADR:" + s(f.adr);
    t += "  (updated at " + hhmm(e.at) + " by " + e.fac + ")";
    var out = [t];
    if (s(f.rmk)) out.push(s(f.rmk));
    return out;
  }
  /** "EQ: DCC ATC Temporary Tower Trigger- Communication/ARTS OTS/ Rlsd to Maint From Apr 14, 2009 2005-UFA, Tech Ops Notified:MIKE" */
  function eqText(e) {
    var f = e.f || {};
    var t = "EQ: " + U(f.facility || e.fac);
    if (f.ocl && s(f.oclType)) t += " " + s(f.oclType) + " Trigger-";
    t += " " + s(f.outage) + "/" + s(f.equip);
    var st = f.status === "OTS" ? " OTS" : f.status === "RS" ? " Reduced Svc" : "";
    t += st + "/";
    if (f.rlsd) t += " Rlsd to Maint";
    if (U(f.reportedBy) && U(f.reportedBy) !== U(f.facility || e.fac)) t += " Rptd by " + U(f.reportedBy);
    if (f.sched) t += " Scheduled";
    t += " From " + dateMixed(e.startAt) + " " + hhmm(e.startAt) + "-" + (e.ufa ? "UFA" : hhmm(e.endAt));
    if (f.techOps) t += ", Tech Ops Notified:" + s(f.notifiedBy);
    if (s(f.remarks)) t += " " + s(f.remarks);
    return [t];
  }
  function suaText(e) {
    var f = e.f || {};
    var t = U(f.name) + (s(f.suaType) ? " " + U(f.suaType) : "") + " active " + dateField(e.startAt) + " " + hhmm(e.startAt) +
      " - " + (e.ufa ? "UFA" : hhmm(e.endAt)) + "  ALTS " + (s(f.low) || "000") + "-" + (s(f.high) || "999");
    if (U(f.facility) && U(f.facility) !== e.fac) t += " " + U(f.facility);
    if (s(f.remarks)) t += " " + s(f.remarks);
    return [t];
  }
  function countText(e) {
    var f = e.f || {}, apt = U(f.apt);
    var out = ["UTC  " + apt + "  " + apt, "Time  | Arrivals   | Departures  |"];
    (Array.isArray(f.rows) ? f.rows : []).forEach(function (r) {
      if (!r || (!+r.arr && !+r.dep)) return;
      out.push(s(r.time) + "  | " + pad(String(+r.arr || 0), 10) + " | " + pad(String(+r.dep || 0), 11) + " |");
    });
    if (s(f.remarks)) out.push(s(f.remarks));
    return out;
  }
  function pad(x, n) { while (x.length < n) x += " "; return x; }
  function pirepText(e) {
    var f = e.f || {};
    var t = "PIREP " + (f.urgent ? "UUA" : "UA") + " OV:" + U(f.ov) + " TM:" + s(f.tm) + " FL:" + U(f.fl) + " TP:" + U(f.tp);
    [["SK", "sk"], ["WX", "wx"], ["TA", "ta"], ["WV", "wv"], ["TB", "tb"], ["IC", "ic"]].forEach(function (k) {
      if (s(f[k[1]])) t += " " + k[0] + ":" + U(f[k[1]]);
    });
    if (s(f.remarks)) t += " RM:" + s(f.remarks);
    return [t];
  }
  function maText(e) {
    var f = e.f || {};
    var t = "MA " + U(f.loc) + " " + (f.color === "Yellow" ? "YELLOW" : "RED") + " ALERT " + s(f.start) + "-" + s(f.end) +
      ", Area Notified:" + (f.notified === false || f.notified === "No" ? "No" : "Yes") + ", " + (f.sector === "Combined" ? "Combined" : "Split");
    var out = [t];
    if (s(f.action)) out.push("Action Taken: " + s(f.action));
    if (s(f.remarks)) out.push(s(f.remarks));
    return out;
  }
  function telconText(e) {
    var f = e.f || {};
    var out = ["TELCON " + (f.event === "Tactical" ? "Tactical" : "Planning") + " " + s(f.time) + " " + s(f.reason) +
      (s(f.facilitators) ? ", Facilitators: " + s(f.facilitators) : "")];
    var who = [];
    Object.keys(TELCON).forEach(function (g) {
      var l = (f.parts && f.parts[g]) || [];
      if (l.length) who.push(g + ": " + l.join(" "));
    });
    if (who.length) out.push(who.join("; "));
    if (s(f.remarks)) out.push(s(f.remarks));
    return out;
  }
  function miscText(e, now) {
    var f = e.f || {};
    var ab = MISC_ABBR[f.sub] || "GEN";
    var head = (e.local ? "LCL " : e.message ? "MSG " : "") + ab + ":";
    if (e.emergency) head = "EMRG BROADCAST " + head;
    var end = e.ufa ? "UFA" : hhmm(e.endAt);
    if (e.cxl) end = hhmm(e.cxl);
    var t = head + " " + (e.startAt ? hhmm(e.startAt) + "-" + end + " " : "") + s(f.remarks);
    if (e.cxl) t += " [CANCELLED]";
    return t.split("\n");
  }
  function sisoText(e) {
    var f = e.f || {};
    var who = s(f.name) + " (" + U(f.oi) + ")";
    if (f.action === "off") return [who + " Off duty position " + U(f.pos || e.pos)];
    if (f.action === "combine") return [who + " Combined positions " + U(f.pos || e.pos) + " " + U(f.with)];
    return [who + " On duty position " + U(f.pos || e.pos)];
  }

  // ---------------------------------------------------------------- the Log text of any entry
  /**
   * Log text lines of an entry. opts.now for the date in keys; opts.byId to look up linked entries.
   */
  function entryLines(e, opts) {
    opts = opts || {};
    var lines;
    switch (e.kind) {
      case "RSTN": lines = [rstnLine1(e), rstnLine2(e), rstnLine3(e)]; break;
      case "MISC": lines = miscText(e, opts.now); break;
      case "DELAY": lines = delayText(e); break;
      case "RWY": lines = rwyText(e); break;
      case "SUM": lines = s(e.f && e.f.remarks).split("\n"); break;
      case "EQ": lines = eqText(e); break;
      case "ICE": lines = [U(e.f.apt) + (e.f.status === "Out" ? " out of deicing at " : " in deicing at ") + hhmm(e.at) +
        (s(e.f.remarks) ? " " + s(e.f.remarks) : "")]; break;
      case "SWAP": {
        var f = e.f || {};
        var t = U(f.facility || e.fac) + (f.status === "Exit" ? " Exited SWAP" : " Entered SWAP") + (s(f.fix) ? " " + U(f.fix) : "") +
          (f.route ? " " + f.route.toLowerCase() : "") + " at " + dateNum(e.at) + " " + hhmm(e.at) + (s(f.until) ? " until " + s(f.until) : "");
        lines = [t + (s(f.remarks) ? " " + s(f.remarks) : "")]; break;
      }
      case "COUNT": lines = countText(e); break;
      case "PIREP": lines = pirepText(e); break;
      case "MA": lines = maText(e); break;
      case "TELCON": lines = telconText(e); break;
      case "SUA": lines = suaText(e); break;
      case "SISO": lines = sisoText(e); break;
      default: lines = [JSON.stringify(e.f || {})];
    }
    lines = lines.filter(function (l, i) { return i === 0 || l !== ""; });
    // prefixes
    if (e.kind === "RSTN") {
      if (e.act === "cancel") lines[0] = "CANCEL " + lines[0];
      if (e.st === "dis") lines[0] = "DISAPPROVED: " + lines[0];
      if (e.st === "wd") lines[0] = "WITHDRAWN: " + lines[0];
    } else if (e.act === "cancel" && e.kind !== "MISC") {
      lines[0] = "CANCEL " + lines[0];
    }
    var last = lines.length - 1;
    if (e.coord) lines[last] += " Coordination Complete";
    if (e.edited) lines[last] += " (E)";
    if (e.fwdBy) lines[last] += " Fwd by " + e.fwdBy;
    if (e.links && e.links.length && opts.byId) {
      var lk = e.links.map(function (id) { var o = opts.byId(id); return o ? o.fac : null; }).filter(Boolean);
      if (lk.length) lines[last] += " - LNK: " + lk.filter(function (x, i) { return lk.indexOf(x) === i; }).join(",");
    }
    if (e.esis && e.esis.length) lines[last] += " - ESIS: " + e.esis.join("/");
    return lines;
  }
  function entryText(e, opts) { return entryLines(e, opts).join("\n"); }

  // ---------------------------------------------------------------- views
  /** The Log filter an entry belongs to (Configure Filters, Exhibit 6-4). */
  function filterOf(e) {
    switch (e.kind) {
      case "RSTN": {
        var t = e.f && e.f.type;
        if (t === "TXT") return "- TXT";
        if (t === "STOP") return "GStop";
        var d = U(e.f && e.f.dir) || defaultDir(t);
        return d === "A" ? "- Arrival" : d === "D" ? "- Departure" : "- En Route";
      }
      case "MISC": return "Misc";
      case "DELAY": return "Delay";
      case "COUNT": return "Count";
      case "TELCON": return "Telcon";
      case "SUM": return "Sum";
      default: return e.kind === "SISO" ? "SISO" : e.kind;
    }
  }
  /** Subscription type of an entry. */
  function subTypeOf(e) {
    switch (e.kind) {
      case "RSTN": return e.f && e.f.type === "STOP" ? "STOP" : e.f && e.f.svr ? "SRSTN" : "RSTN";
      case "DELAY": return "DLY";
      case "ICE": case "EQ": case "RWY": case "SWAP": case "SUM": case "PIREP": case "SUA": return e.kind;
      default: return "OTHER";
    }
  }
  /**
   * Parse subscription lines "[FAC] NOTIFY|APPROVE: TYPES" -> [{fac, mode, types}]. `ALL` matches any facility.
   */
  function parseSubs(text) {
    return String(text || "").split(/\n/).map(function (l) {
      var m = /^\s*([A-Z0-9]{2,5}|ALL)\s+(NOTIFY|APPROVE|INCLUDE)\s*:\s*(.*)$/i.exec(l);
      if (!m) return null;
      return { fac: m[1].toUpperCase(), mode: m[2].toUpperCase(), types: m[3].toUpperCase().split(/[\s,]+/).filter(Boolean) };
    }).filter(Boolean);
  }
  function subscribed(e, subs) {
    var t = subTypeOf(e);
    return (subs || []).some(function (x) {
      return (x.fac === "ALL" || x.fac === e.fac) && (x.types.indexOf(t) >= 0 || x.types.indexOf("ALL") >= 0 ||
        (t === "STOP" && x.types.indexOf("RSTN") >= 0) || (t === "SRSTN" && x.types.indexOf("RSTN") >= 0));
    });
  }

  /** Is the entry in this facility's Pending list? (6.2.5) */
  function inPending(e, fac, subs) {
    if (e.deleted && e.deleted[fac]) return false;
    if (e.logged && e.logged[fac]) return false;
    if (e.removed && e.removed[fac]) return false;
    if (e.kind === "RSTN") {
      if (e.byDcc && e.fac === fac) return false;
      if (e.st === "direct" && e.fac === fac) return false;
      if (fac === "DCC") return e.appr || e.byDcc ? true : subscribed(e, subs) || (e.send && e.send.fac.indexOf("DCC") >= 0);
      if (e.req === fac || (e.prov || []).indexOf(fac) >= 0) return true;
      return !!(e.send && e.send.fac.indexOf(fac) >= 0) || (e.fac !== fac && subscribed(e, subs));
    }
    if (e.kind === "SISO") return false;   // sign on / off stays in the facility's own Log
    if (e.fac === fac && !(e.kind === "MISC" && e.message)) return false;
    if (e.emergency) return true;
    if (e.local) return false;
    if (e.send && e.send.fac.indexOf(fac) >= 0) return true;
    if (e.kind === "MISC" && e.message && e.fac === fac) return false;
    return e.fac !== fac && subscribed(e, subs);
  }

  /**
   * The approval icon a facility sees for an entry (Exhibit 6-14):
   * "!" must act, "?" coordinating, "conf" conference, "ok" approved, "x" disapproved, "wd" withdrawn, "" none.
   */
  function iconFor(e, fac) {
    if (e.kind !== "RSTN") return "";
    if (e.byDcc) return "";
    switch (e.st) {
      case "apvd": case "direct": return "ok";
      case "dis": return "x";
      case "wd": return "wd";
      case "coord": {
        if (e.conf && (fac === e.req || (e.prov || []).indexOf(fac) >= 0 || fac === "DCC")) return "conf";
        if ((e.prov || []).indexOf(fac) >= 0 && e.ps[fac] !== "Y") return "!";
        if (fac === "DCC" && e.appr) return (e.prov || []).every(function (p) { return e.ps[p] === "Y"; }) ? "!" : "?";
        return "?";
      }
    }
    return "";
  }
  /** Status column: "ZNY: ?" per provider, "!" for the viewing provider (6.2.5.1). */
  function statusFor(e, fac) {
    if (e.kind !== "RSTN" || e.byDcc) return "";
    return (e.prov || []).map(function (p) {
      var v = e.ps && e.ps[p] || "?";
      if (v === "?" && p === fac) v = "!";
      return p + ": " + v;
    }).join("\n");
  }
  var ICON_ORDER = { conf: 0, "!": 1, "?": 2, ok: 3, x: 4, wd: 5, "": 6 };
  function typeCol(e) {
    if (e.kind === "RSTN") return e.f && e.f.type === "STOP" ? "STOP" : e.f && e.f.svr ? "SRSTN" : "RSTN";
    return { MISC: "Misc", DELAY: "Delay", COUNT: "Count", TELCON: "Telcon", SUM: "Sum" }[e.kind] || e.kind;
  }
  /** Rows of a facility's Pending table, newest first. */
  function pendingRows(entries, fac, opts) {
    opts = opts || {};
    var subs = opts.subs || [];
    var rows = entries.filter(function (e) { return inPending(e, fac, subs); }).map(function (e) {
      var ic = iconFor(e, fac);
      return { id: e.id, e: e, icon: ic, time: hhmm(e.at), type: typeCol(e), fac: e.kind === "RSTN" ? e.req : e.fac,
        text: entryText(e, opts), status: statusFor(e, fac), action: ic === "!" || ic === "conf" };
    });
    rows.sort(function (a, b) { return b.e.sub - a.e.sub; });
    return rows;
  }
  /** Pending counters: [in pending, needing action] for the status bar "Pending: 8 / 2". */
  function pendingCounts(entries, fac, opts) {
    var r = pendingRows(entries, fac, opts);
    return [r.length, r.filter(function (x) { return x.action; }).length];
  }
  /** "Requests Awaiting Approval:" (my requests still coordinating) and "Proposed RSTNs on me:". */
  function pendingTallies(entries, fac) {
    var mine = 0, onMe = 0;
    entries.forEach(function (e) {
      if (e.kind !== "RSTN" || e.st !== "coord") return;
      if (fac === "DCC") { if (e.appr) mine++; return; }
      if (e.req === fac) mine++;
      if ((e.prov || []).indexOf(fac) >= 0 && e.ps[fac] !== "Y") onMe++;
    });
    return { awaiting: mine, onMe: onMe };
  }
  /**
   * A facility's Log: entries it logged and has not deleted, oldest first. opts.current: "Showing Current Only";
   * opts.filters: array of FILTERS names to show (null = all).
   */
  function logRows(entries, fac, opts) {
    opts = opts || {};
    var now = opts.now || Date.now();
    var rows = entries.filter(function (e) {
      if (!e.logged || !e.logged[fac] || (e.deleted && e.deleted[fac])) return false;
      if (opts.current && !E.isCurrent(e, now)) return false;
      if (opts.filters) {
        var fo = filterOf(e);
        if (opts.filters.indexOf(fo) < 0) return false;
      }
      return true;
    });
    rows.sort(function (a, b) { return (a.logged[fac] || a.sub) - (b.logged[fac] || b.sub); });
    return rows.map(function (e) {
      return { id: e.id, e: e, time: hhmm(e.kind === "RSTN" ? e.sub : e.at), text: entryText(e, opts), oi: e.oi,
        lines: entryLines(e, opts) };
    });
  }

  // ---------------------------------------------------------------- validation (ERROR popup texts)
  function validateRstn(f, h) {
    var errs = [], t = f.type || "MIT";
    if (!s(h.req)) errs.push("Requesting is a required field.");
    if (!s(h.prov) && t !== "STOP" && t !== "TBM") errs.push("Providing is a required field.");
    if (!s(h.start)) errs.push("Start Time is a required field.");
    if (!s(h.end)) errs.push("End Time is a required field.");
    if (s(h.start) && !/^\d{4}$/.test(s(h.start))) errs.push("Start Time must be HHMM.");
    if (s(h.end) && !/^\d{4}$/.test(s(h.end))) errs.push("End Time must be HHMM.");
    if (t !== "TXT" && !s(f.apt) && !s(f.via)) errs.push("Airport or via NAS ELEMENT is a required field.");
    if (t === "TXT" && !s(f.remarks)) errs.push("Text is a required field.");
    if (t === "MIT" || t === "MINIT") {
      var v = s(f.value);
      var optional = quals(f).length || s(f.alt) || s(f.spd);
      if (v === "" && !optional) errs.push("Minutes/Miles in trail must be > 0");
      else if (v !== "" && (!/^\d{1,3}$/.test(v) || (+v <= 0 && !optional))) errs.push("Minutes/Miles in trail must be > 0");
    }
    if (s(f.spd) && !/^\d{2,3}$/.test(s(f.spd))) errs.push("Speed must be 2-3 digits.");
    if (s(f.alt) && !/^\d{2,3}$|^\d{3}B\d{3}$/.test(U(f.alt))) errs.push("Altitude must be a flight level (e.g. 240).");
    return errs;
  }
  /** Validation of a panel before Submit; returns error strings (empty when valid). */
  function validate(kind, f, h) {
    f = f || {}; h = h || {};
    var errs = [];
    switch (kind) {
      case "RSTN": return validateRstn(f, h);
      case "MISC":
        if (!s(f.remarks)) errs.push("Remarks is a required field.");
        if (h.local && h.facs && h.facs.length) errs.push("Cannot forward Local Only message to external facility.");
        if (s(h.start) && !s(h.end) && !h.ufa) errs.push("End Time is a required field.");
        if (!s(h.start) && (s(h.end) || h.ufa)) errs.push("Start Time and Date are required.");
        break;
      case "DELAY": {
        var d = U(f.dtype);
        if (!d) errs.push("Type of Delay is a required field.");
        if (d !== "D" && !s(f.fac)) errs.push("Facility Holding is a required field.");
        if (!s(f.apt)) errs.push((d === "D" ? "DPT Airport" : "Arriving") + " is a required field.");
        var rows = (f.rows || []).filter(function (r) { return r && (s(r.len) || s(r.time)); });
        if (!rows.length) errs.push("No delay found.  Entry ignored.");
        rows.forEach(function (r) {
          var L = s(r.len);
          if (/^hold/i.test(L)) { if (d !== "A") errs.push("Holding can only be used for Arrival Delay entries"); }
          else if (!/^\d{1,3}$/.test(L) || +L > 600 || +L % 15) errs.push("Delay Length MUST be 0 - 600 (15 min increments) or the value Holding");
          if (s(r.time) && !/^\d{4}$/.test(s(r.time))) errs.push("Time must be HHMM.");
        });
        break;
      }
      case "RWY":
        if (!s(f.apt)) errs.push("Apt is a required field.");
        if (!s(f.arr) && !s(f.dep)) errs.push("Runway Information is not complete.");
        if (s(f.adj) && !s(f.arr)) errs.push("An Arrival Runway is required for an AAR Adjustment.");
        if (s(f.adj) && !s(f.dyn)) errs.push("Dyn AAR is a required field.");
        if (s(f.dep) && !s(f.adr)) errs.push("ADR is a required field for a departure runway configuration.");
        if (s(f.arr) && !s(f.strat) && !s(f.dyn)) errs.push("Dyn AAR is a required field.");
        break;
      case "SUM": if (!s(f.remarks)) errs.push("Remarks is a required field."); break;
      case "EQ":
        if (!s(f.facility)) errs.push("Facility is a required field.");
        if (!s(f.outage)) errs.push("Outage Type is a required field.");
        if (!s(f.equip)) errs.push("Equipment ID is a required field.");
        if (!f.rlsd && !f.status) errs.push("Equipment Status is a required field.");
        if (f.ocl && !s(f.oclType)) errs.push("Operational Capability Level type is required.");
        if (!s(h.start)) errs.push("Start Time is a required field.");
        if (!s(h.end) && !h.ufa) errs.push("End Time is a required field.");
        break;
      case "ICE": if (!s(f.apt)) errs.push("Airport is a required field."); else if (/[\/,\s]/.test(s(f.apt))) errs.push("Only one airport per Deicing Log entry is allowed."); break;
      case "SWAP":
        if (!s(f.facility)) errs.push("Facility is a required field.");
        if (f.route && !s(f.fix)) errs.push("Fix or Route is a required field when Route Status is selected.");
        break;
      case "COUNT": if (!s(f.apt)) errs.push("Airport is a required field."); break;
      case "PIREP":
        if (!s(f.ov)) errs.push("Location (OV) is a required field.");
        if (!/^\d{4}$/.test(s(f.tm))) errs.push("Report Time (TM) is a required field.");
        if (!s(f.fl)) errs.push("Altitude (FL) is a required field.");
        if (!s(f.tp)) errs.push("Aircraft Type (TP) is a required field.");
        break;
      case "MA":
        if (!s(f.loc)) errs.push("Sector/Airport is a required field.");
        if (!/^\d{4}$/.test(s(f.start))) errs.push("Start Time is a required field.");
        if (!/^\d{4}$/.test(s(f.end))) errs.push("End Time is a required field.");
        break;
      case "TELCON":
        if (!s(f.time)) errs.push("Zulu Time is a required field.");
        if (!s(f.reason)) errs.push("Reason is a required field.");
        if (!s(f.facilitators)) errs.push("ATCSCC Facilitators is a required field.");
        break;
      case "SUA":
        if (!s(f.name)) errs.push("SUA Name is a required field.");
        if (s(f.name).length > 200) errs.push("SUA Name list is limited to 200 characters.");
        if (!s(f.facility)) errs.push("Controlling Facility is a required field.");
        if (!s(h.start)) errs.push("Start Time is a required field.");
        if (!s(h.end) && !h.ufa) errs.push("End Time is a required field.");
        if (!/^\d{3}$/.test(s(f.high))) errs.push("High Altitude is a required field.");
        break;
    }
    return errs;
  }
  /** Engine error codes -> popup text. */
  var ERRORS = {
    providing_required: "Providing is a required field.",
    times_required: "Start Time and End Time are required fields.",
    expired: "The End Time has already passed. This restriction cannot be submitted.",
    duplicate_overlap: "A duplicate restriction already exists for an overlapping time period.",
    not_requester: "Only the requesting facility may modify or cancel this restriction.",
    already_changed: "This restriction has already been modified or cancelled.",
    dcc_no_approval: "The ATCSCC may not modify a restriction that does not require approval.",
    local_only_fac: "Cannot forward Local Only message to external facility.",
    not_provider: "Only a providing facility may accept this restriction.",
    not_coordinating: "Coordination for this restriction is already complete.",
    already_accepted: "Your facility has already accepted this restriction.",
    needs_approval: "This restriction requires ATCSCC approval and cannot be force accepted.",
    dcc_only: "Only the ATCSCC may approve or disapprove restrictions.",
    no_approval_needed: "This restriction does not require ATCSCC approval.",
    no_passback: "Passback is only available to a providing facility of an approved restriction.",
    not_yours: "You may only edit entries made by your facility.",
    orig_not_found: "No existing Restriction found to modify.",
    not_found: "Entry not found.",
    no_facility: "Not signed in to a facility.",
    not_signed_in: "Not signed in to NTML.",
    not_authorized: "You are not authorized for this facility.",
  };
  function errorText(code) { return ERRORS[code] || String(code || "Error"); }

  /** MyEntry default names (Table 6-2): "MIT_ZDC/IAD 1500-1600 ATL WHITE", "DELAYS_03_10_09_2342". */
  function myEntryName(kind, f, h, now) {
    var d = new Date(now || Date.now());
    var stamp = p2(d.getUTCMonth() + 1) + "_" + p2(d.getUTCDate()) + "_" + String(d.getUTCFullYear()).slice(2) + "_" + p2(d.getUTCHours()) + p2(d.getUTCMinutes());
    f = f || {}; h = h || {};
    if (kind === "RSTN") return (f.type || "MIT") + "_" + U(h.req) + "/" + slash(h.prov) + " " + s(h.start) + "-" + s(h.end) + " " + slash(f.apt) + " " + slash(f.via);
    var name = { MISC: "MISC", DELAY: "DELAYS", RWY: "RWY", SUM: "SUM", EQ: "EQ", ICE: "ICE", SWAP: "SWAP", COUNT: "COUNT",
      PIREP: "PIREP", MA: "MA", TELCON: "TELCON", SUA: "SUA", MRSTN: "MRSTN" }[kind] || kind;
    return name + "_" + stamp;
  }

  // ---------------------------------------------------------------- the hub feed for EDST GI
  /**
   * Approved restrictions now in effect or starting later today, and those cancelled, for GET /hub/ntml/active.
   * Each item: {id, state: "active"|"future"|"cancelled", text, rstn (line 1), artccs, req, prov, type, startAt, endAt, changedAt, endedAt}.
   */
  function activeItems(entries, now) {
    var byId = {};
    entries.forEach(function (e) { byId[e.id] = e; });
    var items = [];
    entries.forEach(function (e) {
      if (e.kind !== "RSTN" || e.act === "cancel") return;
      if (e.st !== "apvd" && e.st !== "direct") return;
      var one = function (state, changedAt, endedAt) {
        var t = [rstnLine1(e), rangeText(e) + (s(e.f.cause) ? ", " + s(e.f.cause) : ""), e.req + ":" + e.prov.join("/")].join(" ");
        items.push({ id: e.id, state: state, text: t, rstn: rstnLine1(e), artccs: E.artccsOf(e), req: e.req, prov: e.prov.slice(), type: e.f.type,
          startAt: e.startAt, endAt: e.ufa ? null : e.endAt, changedAt: changedAt, endedAt: endedAt || null });
      };
      if (e.cxl) { if (now - e.cxl < 6 * 3600e3) one("cancelled", e.cxl, e.cxl); return; }
      if (e.supBy) {
        var nx = byId[e.supBy];
        if (nx && (nx.st === "apvd" || nx.st === "direct")) return;   // the modification carries on as its own item
      }
      if (e.endAt <= now) return;
      var at = (e.aprv && e.aprv.at) || e.sub;
      one(e.startAt <= now ? "active" : "future", at);
    });
    return items;
  }

  return {
    TABS: TABS, CAUSES: CAUSES, QUALIFIERS: QUALIFIERS, RTYPE_LABEL: RTYPE_LABEL, MISC_TYPES: MISC_TYPES, WX_COND: WX_COND,
    AAR_ADJ: AAR_ADJ, RWY_COLORS: RWY_COLORS, OUTAGE_TYPES: OUTAGE_TYPES, OCL_TYPES: OCL_TYPES, TURB: TURB, ICING: ICING,
    TELCON: TELCON, TELCON_REASONS: TELCON_REASONS, EXT_FACS: EXT_FACS, ESIS_AREAS: ESIS_AREAS, INT_POS: INT_POS,
    FILTERS: FILTERS, SUB_TYPES: SUB_TYPES, ICON_ORDER: ICON_ORDER,
    hhmm: hhmm, titleTime: titleTime, dateField: dateField, dateNum: dateNum, parseHhmm: parseHhmm, defaultDir: defaultDir,
    rstnLine1: rstnLine1, rstnLine2: rstnLine2, rstnLine3: rstnLine3, rstnStatus: rstnStatus, rstnKey: rstnKey,
    entryLines: entryLines, entryText: entryText, filterOf: filterOf, subTypeOf: subTypeOf, parseSubs: parseSubs,
    inPending: inPending, iconFor: iconFor, statusFor: statusFor, pendingRows: pendingRows, pendingCounts: pendingCounts,
    pendingTallies: pendingTallies, logRows: logRows, validate: validate, errorText: errorText, myEntryName: myEntryName,
    activeItems: activeItems,
  };
});
