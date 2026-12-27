/*
 * VATFLOW Tower Cab - IDS (an app on any screen's MENU): the tower information display page,
 * laid out like a real ATCT IDS page (Matt's photo of the Atlanta tower IDS, 2026-12-16), for
 * whichever airport the cab is working (cfg.icao):
 *
 *   top left        A / <arrival ATIS code> <ATIS time>, the approach in use + the arrival runways
 *   METAR           the airport's METAR, with the Zulu clock
 *   AW              the wind: the field's live ITWS wind (magnetic, runwayweather.com) where it has
 *                   one, else the METAR, else the ATIS
 *   APREQ'S         strips with a VATFLOW FCA release time (REL): destination / time
 *   HOLDS           VATFLOW hub ground stops: airport / until; under it the hub's restrictions
 *                   that name the airport
 *   EDCT'S          strips with a VATFLOW TMU EDCT: destination / time
 *   NOTAMS/CLOSURES a summary of the ATIS's flags (RNAV OTG, BIRDS, LAHSO ...), then the cab's
 *                   own closures (CLOSURES app), then the VATSIM ATIS's NOTAMs; the real FAA D-ATIS
 *                   NOTAMs (atis.info, else datis.clowd.io, direct or through a CORS proxy) only while
 *                   the field has no VATSIM ATIS (Matt 2026-12-27: the IDS must match VATSIM)
 *   DEP ATIS        the departure ATIS letter (KMCO_D_ATIS; a single ATIS is both)
 *   SPLITS          the field's DEL / GND / TWR controllers online (CD / GC / LC)
 *   DEP SPLIT       which directions each departure runway takes (the VATFLOW IDST SID rules,
 *                   else the departures queued for it)
 *   TRIPLE OPS      FTA / FTD: three or more arrival / departure runways in use
 *   ASDE-X          the flow (the departure runway's direction), RNAV SIDS when the airport has them
 *   DEPARTURE INTERVALS
 *                   the airport's SIDs grouped N / W / S / E by where they go (nav data, worked out
 *                   by the strip bay feed: DEPSEQ_<ICAO>.sids), each with the departures queued for
 *                   it, a VATFLOW miles-in-trail restriction naming it or its exit fixes, and the
 *                   last departure on it. With no SIDs: the departure fixes seen in the queue.
 *
 * The Tower SUP desk (vatflow.io sup.html, the airport's shared config on the hub: TAXICFG, VatflowDepSeq
 * .taxiConfigFor(.., true).ids) can set the approach, NOTAM lines (listed first), SPLITS, TRIPLE OPS, the ASDE-X
 * flow, the RNAV SIDS mark and a DEPARTURE INTERVALS text per SID; anything it leaves empty / AUTO is worked out
 * as described above.
 *
 * The runways, ATIS, controllers and queue come from the strip bay feed (TWROPS_<ICAO>,
 * DEPSEQ_<ICAO>, OPS_<ICAO>, STRIPS_<ICAO>); flow programs from the VATFLOW hub (read only).
 */
var IdsView = (function () {
  var DATIS_MS = 10 * 60000;
  var DATIS_SRC = ["https://atis.info/api/", "https://datis.clowd.io/api/"];
  var PROXY = [function (u) { return u; }, function (u) { return "https://api.allorigins.win/raw?url=" + encodeURIComponent(u); }];
  var DIRS = ["N", "W", "S", "E"];                  // the order on the page (as the photo)
  var DIR_START = { N: 315, E: 45, S: 135, W: 225 };
  var LAST_DEP_MS = 60 * 60000;

  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = "0" + s; return s; }
  function hhmm(ms) { var d = new Date(ms); return pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2); }
  function lines(list, empty) {
    return list.length ? list.map(function (l) { return '<div class="is-l">' + l + "</div>"; }).join("") : '<div class="is-l is-dim">' + (empty || "") + "</div>";
  }

  function IdsView(el, cfg) {
    this.el = el;
    this.cfg = cfg;
    this.metar = null;
    this.itws = null;           // the live ITWS wind {dirMag, kt, gust} or null
    this.datis = null;          // [{type, datis, time}] or null
    this.hub = null;
    this.cache = {};
    el.innerHTML = '<div class="is-root">' +
      '<div class="is-tl"><div class="is-an"></div><div class="is-app"></div></div>' +
      '<div class="is-aw"></div>' +
      '<div class="is-metar"><div class="is-clock"></div><div class="is-mtxt"></div></div>' +
      '<div class="is-box is-apreq"><div class="is-h">APREQ\'S</div><div class="is-c is-apreqc"></div></div>' +
      '<div class="is-box is-holds"><div class="is-h">HOLDS</div><div class="is-c is-holdc"></div>' +
      '<div class="is-sub"><span>RESTRICTIONS</span></div><div class="is-c is-restc"></div></div>' +
      '<div class="is-box is-edct"><div class="is-h">EDCT\'S</div><div class="is-c is-edctc"></div></div>' +
      '<div class="is-box is-notam"><div class="is-h">NOTAMS/CLOSURES</div><div class="is-sum"></div><div class="is-c is-notc"></div></div>' +
      '<div class="is-box is-datis"><div class="is-h">DEP ATIS</div><div class="is-letter"></div></div>' +
      '<div class="is-box is-splits"><div class="is-h">SPLITS</div><div class="is-c is-splc"></div></div>' +
      '<div class="is-box is-dsplit"><div class="is-h">DEP SPLIT</div><div class="is-c is-dspc"></div></div>' +
      '<div class="is-box is-triple"><div class="is-h">TRIPLE OPS</div><div class="is-c is-tric"></div></div>' +
      '<div class="is-box is-asdex"><div class="is-h">ASDE-X</div><div class="is-c is-asxc"></div></div>' +
      '<div class="is-dep"><div class="is-dh">DEPARTURE INTERVALS</div><div class="is-grid"></div></div>' +
      "</div>";
    var q = function (c) { return el.querySelector(c); };
    this.f = { an: q(".is-an"), app: q(".is-app"), aw: q(".is-aw"), metar: q(".is-mtxt"), clock: q(".is-clock"), apreq: q(".is-apreqc"),
      hold: q(".is-holdc"), rest: q(".is-restc"), edct: q(".is-edctc"), sum: q(".is-sum"), not: q(".is-notc"), letter: q(".is-letter"),
      spl: q(".is-splc"), dsp: q(".is-dspc"), tri: q(".is-tric"), asx: q(".is-asxc"), grid: q(".is-grid") };
  }

  IdsView.prototype.start = function () {
    var self = this, icao = this.cfg.icao;
    VatflowFeed.pollMetars([icao], function (m) { self.metar = m[icao] || null; });
    if (VatflowOps.pollItws) VatflowOps.pollItws(icao, function (w) { self.itws = w; });
    if (typeof VatflowHub !== "undefined") VatflowHub.listen(function (h) { self.hub = h; });
    (function datis() { self.fetchDatis(); setTimeout(datis, DATIS_MS); })();
  };

  /** The real D-ATIS: each source direct, then through a CORS proxy; the first with text wins. */
  IdsView.prototype.fetchDatis = function () {
    var self = this, icao = this.cfg.icao, tries = [];
    DATIS_SRC.forEach(function (s) { PROXY.forEach(function (p) { tries.push(p(s + icao)); }); });
    (function next(i) {
      if (i >= tries.length) return;
      VatflowFeed.httpGet(tries[i], function (err, text) {
        var list = null;
        if (!err) { try { list = VatflowDatis.normalizeDatis(JSON.parse(text)); } catch (e) { list = null; } }
        if (list && list.length) { self.datis = list; return; }
        next(i + 1);
      });
    })(0);
  };

  // ------------------------------------------------------------------ pieces (plain functions, tested)

  /**
   * The NOTAM clauses of ATIS texts (one text per station), in order, once each. Pieces the parser can take for a
   * NOTAM but aren't one are left out: the observation time ("0153Z"), a header ("KMCO ATIS INFORMATION F") and
   * the closing ("ADVS YOU HAVE INFO F").
   */
  IdsView.notamLines = function (texts) {
    var out = [], seen = {};
    (texts || []).forEach(function (t) {
      if (!t || typeof VatflowDatis === "undefined") return;
      VatflowDatis.parseAtis(t).forEach(function (s) {
        var x = String(s.text || "").replace(/[.\s]+$/, "").trim();
        if (s.kind !== "notam" || !/[A-Z0-9]/i.test(x) || seen[x] || IdsView.notNotam(x)) return;
        seen[x] = true;
        out.push(x);
      });
    });
    return out;
  };

  /** True for ATIS pieces that aren't NOTAMs: a time alone, the header, the closing. */
  IdsView.notNotam = function (x) {
    var t = String(x || "").toUpperCase().replace(/\s+/g, " ").trim();
    return /^\d{4} ?Z$/.test(t) || /\bATIS\b.*\bINFO(RMATION)?\b/.test(t) || /^(ADVS?|ADVISE)\b.*\bINFO/.test(t) || /\bYOU HAVE INFO/.test(t);
  };

  /** "RNAV OTG - BIRDS - LAHSO": the ATIS's operational flags, "" for none. */
  IdsView.atisFlags = function (text) {
    var t = " " + String(text || "").toUpperCase().replace(/\s+/g, " ") + " ", out = [];
    if (/RNAV (OFF THE GROUND|OTG)|RNAV DEP|RNAV SIDS? IN USE/.test(t)) out.push("RNAV OTG");
    if (/BIRD/.test(t)) out.push("BIRDS");
    if (/LAHSO|LAND AND HOLD/.test(t)) out.push("LAHSO");
    if (/WIND ?SHEAR|\bWS\b|LLWS/.test(t)) out.push("WIND SHEAR");
    if (/CRANE/.test(t)) out.push("CRANES");
    if (/CONVERGING/.test(t)) out.push("CONVERGING");
    return out.join(" - ");
  };

  /** The approach in use from the ATIS, short: SVA (simultaneous visuals), VA, ILS, RNAV, LOC; else ARR. */
  IdsView.approachCode = function (text) {
    var t = String(text || "").toUpperCase();
    if (/SIMUL\w*\s+(VIS|VISUAL)/.test(t)) return "SVA";
    if (/\bVIS(UAL)?\s+(APCH|APPROACH)/.test(t)) return "VA";
    if (/\bILS\b/.test(t)) return "ILS";
    if (/\bRNAV\b|\bRNP\b/.test(t) && /APCH|APPROACH/.test(t)) return "RNAV";
    if (/\bLOC\b/.test(t)) return "LOC";
    return "ARR";
  };

  /** "1352" out of an ATIS text (its observation time), else "". */
  IdsView.atisTime = function (text) {
    var m = /\b(\d{4})\s?Z\b/.exec(String(text || "").toUpperCase());
    return m ? m[1] : "";
  };

  /** The wind as on the AW line: "290 05", "VRB 03", "310 12G22". */
  IdsView.awText = function (w) {
    if (!w) return "";
    var d = /^\d+$/.test(String(w.dir)) ? pad(+w.dir, 3) : String(w.dir || "");
    return d + " " + pad(+w.kt || 0, 2) + (w.gust ? "G" + w.gust : "");
  };

  /** Restrictions (hub, object or list) that name the airport: [{restriction, requesting, providing, start, stop}]. */
  IdsView.restrictionsFor = function (restr, icao, lid) {
    var list = Array.isArray(restr) ? restr : Object.keys(restr || {}).map(function (k) { return restr[k]; });
    var re = new RegExp("\\b(" + icao + (lid ? "|" + lid : "") + ")\\b");
    return list.filter(function (x) {
      return x && re.test(String(x.restriction || "").toUpperCase() + " " + String(x.requesting || "").toUpperCase() + " " + String(x.providing || "").toUpperCase());
    });
  };

  /** A miles / minutes in trail restriction naming one of the words (a SID or its exit fixes): "20 MIT" | "10 MINIT" | "". */
  IdsView.trailFor = function (restr, words) {
    var list = Array.isArray(restr) ? restr : Object.keys(restr || {}).map(function (k) { return restr[k]; });
    var re = words && words.length ? new RegExp("\\b(" + words.join("|") + ")\\b") : null;
    for (var i = 0; re && i < list.length; i++) {
      var t = String((list[i] && list[i].restriction) || "").toUpperCase();
      if (!re.test(t)) continue;
      var m = /(\d+)\s*(MIT|MINIT)\b/.exec(t);
      if (m) return m[1] + " " + m[2];
    }
    return "";
  };

  /** Ground stops (hub) as "CLT / 1500", with the until time's digits. */
  IdsView.holdLines = function (groundStops) {
    var out = [];
    for (var k in groundStops || {}) {
      var g = groundStops[k];
      if (!g || !g.airport) continue;
      var a = String(g.airport).toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, ""), u = String(g.until || "").replace(/[^0-9]/g, "").slice(0, 4);
      out.push(esc(a) + " / " + (u || "----") + (String(g.scope || "").trim() ? " " + esc(String(g.scope).trim().toUpperCase()) : ""));
    }
    return out.sort();
  };

  /** Strips with a release time of kind src ("REL" | "EDCT") -> ["ORD / 1415"], earliest first. */
  IdsView.releaseLines = function (strips, src) {
    var list = [];
    for (var cs in strips || {}) {
      var s = strips[cs];
      if (s && s.rel && s.rel.t && s.rel.src === src) list.push({ d: s.dest || "----", t: s.rel.t, cs: cs });
    }
    list.sort(function (a, b) { return a.t - b.t; });
    return list.map(function (x) { return esc(x.d) + " / " + hhmm(x.t) + ' <span class="is-cs">' + esc(x.cs) + "</span>"; });
  };

  /** The field's controllers online -> ["LC: 2 WAYS", "GC: 1 WAY", "CD: --"]; set: the SUP desk's text per position, first. */
  IdsView.splitLines = function (ctl, set) {
    var n = { LC: 0, GC: 0, CD: 0 }, kind = { TWR: "LC", GND: "GC", DEL: "CD" };
    (ctl || []).forEach(function (c) { var k = kind[String(c.cs || "").split("_").pop()]; if (k) n[k]++; });
    return ["LC", "GC", "CD"].map(function (k) {
      return k + ": " + (set && set[k] ? set[k] : n[k] ? n[k] + (n[k] > 1 ? " WAYS" : " WAY") : "--");
    });
  };

  /** TRIPLE OPS lines: "on" / "off" from the SUP desk, else ON with three or more runways in use. */
  IdsView.tripleLines = function (arrIds, depIds, sup) {
    function one(name, n, v) { return name + ((v === "on" || (v !== "off" && n >= 3)) ? " ON" : "--"); }
    return [one("FTA", (arrIds || []).length, sup && sup.fta), one("FTD", (depIds || []).length, sup && sup.ftd)];
  };

  /** "WEST" / "NORTH" ...: the way the first departure runway points. */
  IdsView.flowOf = function (es, depIds) {
    var e = (es || []).filter(function (x) { return (depIds || []).indexOf(x.id) >= 0; })[0];
    if (!e) return "";
    return ["NORTH", "EAST", "SOUTH", "WEST"][Math.floor(((e.hdg + 45) % 360) / 90)];
  };

  /**
   * DEP SPLIT: [{id, dirs: "NW"}] for each departure runway: the directions of the SIDs the IDST
   * rules send there, else of the departures queued for it; one runway alone takes ALL.
   */
  IdsView.depSplit = function (depIds, sids, rules, seq) {
    var ids = (depIds || []).slice(), dirOf = {};
    (sids || []).forEach(function (g) { dirOf[g.sid] = g.dir; });
    if (ids.length === 1) return [{ id: ids[0], dirs: "ALL" }];
    return ids.map(function (id) {
      var got = {};
      for (var sid in rules || {}) if (rules[sid] === id && dirOf[sid]) got[dirOf[sid]] = true;
      if (!Object.keys(got).length && seq) (seq.runways || []).forEach(function (r) {
        if (r.id !== id) return;
        r.rows.forEach(function (row) {
          var d = dirOf[row.sid] || (row.brg != null && typeof VatflowDepSeq !== "undefined" ? VatflowDepSeq.compass4(row.brg) : "");
          if (d) got[d] = true;
        });
      });
      return { id: id, dirs: DIRS.filter(function (d) { return got[d]; }).join("") || "--" };
    });
  };

  /**
   * DEPARTURE INTERVALS: {N: [{sid, count, trail, last}], W: ..., S: ..., E: ...}. Gates are the
   * airport's SIDs (seq.sids), else the fixes of the departures queued now. count: queued for it,
   * trail: the SUP desk's text for it (set: {SIDBASE: text}), else a hub MIT naming it or its exits,
   * last: {cs, ago (s)} the last departure on it in the hour.
   */
  IdsView.intervalGroups = function (seq, deps, restr, now, set) {
    var D = typeof VatflowDepSeq !== "undefined" ? VatflowDepSeq : null, gates = (seq && seq.sids) || [], bySid = !!gates.length;
    var rows = [];
    ((seq && seq.runways) || []).forEach(function (r) { rows = rows.concat(r.rows || []); });
    if (!bySid) {
      var seen = {};
      rows.forEach(function (r) {
        if (!r.fix || seen[r.fix] || r.brg == null || !D) return;
        seen[r.fix] = true;
        gates.push({ sid: r.fix, brg: r.brg, dir: D.compass4(r.brg), exits: [] });
      });
    }
    var out = { N: [], W: [], S: [], E: [] };
    gates.forEach(function (g) {
      if (!out[g.dir]) return;
      var count = rows.filter(function (r) { return bySid ? r.sid === g.sid : r.fix === g.sid; }).length, last = null;
      (deps || []).forEach(function (d) {
        if (!D || now - d.t > LAST_DEP_MS) return;
        if (D.sidBase(D.sidFromRoute(d.route)) !== g.sid && !(!bySid && (" " + String(d.route || "").toUpperCase() + " ").indexOf(" " + g.sid + " ") >= 0)) return;
        if (!last || d.t > last.t) last = { cs: d.cs, t: d.t };
      });
      out[g.dir].push({ sid: g.sid, brg: g.brg, count: count, trail: (set && set[g.sid]) || IdsView.trailFor(restr, [g.sid].concat(g.exits || [])),
        last: last ? { cs: last.cs, ago: Math.round((now - last.t) / 1000) } : null });
    });
    DIRS.forEach(function (d) {
      out[d].sort(function (a, b) { return ((a.brg - DIR_START[d] + 360) % 360) - ((b.brg - DIR_START[d] + 360) % 360); });
    });
    return out;
  };

  // ------------------------------------------------------------------ drawing

  // text that must stay inside its box whatever the font (the sim's is wider than a browser's,
  // Matt 2026-12-24: "AW 140 27G39" ran over the METAR): [largest px, smallest px, by height too]
  var FIT = { an: [19, 11], app: [19, 11], aw: [44, 20], metar: [20, 12, true], not: [15, 10, true], letter: [120, 60] };

  /** Shrinks el's font from max px until its text fits its box (width, and height with tall). */
  IdsView.fit = function (el, max, min, tall) {
    var px = max;
    el.style.fontSize = px + "px";
    if (tall) el.style.lineHeight = Math.round(px * 1.3) + "px";
    var guard = 0;
    while (px > min && guard++ < 40 && (el.scrollWidth > el.clientWidth + 1 || (tall && el.scrollHeight > el.clientHeight + 1))) {
      px -= 1;
      el.style.fontSize = px + "px";
      if (tall) el.style.lineHeight = Math.round(px * 1.3) + "px";
    }
    return px;
  };

  IdsView.prototype.set = function (k, html) {
    if (this.cache[k] === html) return;
    this.cache[k] = html;
    this.f[k].innerHTML = html;
    if (FIT[k]) IdsView.fit(this.f[k], FIT[k][0], FIT[k][1], FIT[k][2]);
  };

  IdsView.prototype.render = function () {
    var cfg = this.cfg, icao = cfg.icao, lid = cfg.lid || (/^K[A-Z0-9]{3}$/.test(icao) ? icao.slice(1) : icao), now = Date.now(), O = VatflowOps;
    var ops = VatflowStore.get("TWROPS_" + icao, null), es = O.ends(cfg.runways);
    var D = typeof VatflowDepSeq !== "undefined" ? VatflowDepSeq : null, seq = D ? D.stored(icao, now) : null;
    var atis = ops && ops.atis ? ops.atis : null, atisText = atis ? atis.text || "" : "";
    var it = this.itws, wind = it ? { dir: it.dirMag, kt: it.kt, gust: it.gust } : this.metar && this.metar.wind ? this.metar.wind : ops && ops.wind;
    var hub = this.hub, restr = hub ? hub.restrictions : null;
    var arrIds = ops && ops.arr ? ops.arr.ids : [], depIds = seq && seq.depIds && seq.depIds.length ? seq.depIds : ops && ops.dep ? ops.dep.ids : [];
    var shared = D ? D.taxiConfigFor(icao, VatflowStore.get("TAXICFG", null) || undefined, true) : null;
    var sup = shared ? shared.ids : null;     // the Tower SUP desk's IDS settings
    this.sup = sup;

    // top: ATIS, approach, METAR, clock, wind
    var arrCode = atis ? atis.arr || atis.code : "", depCode = atis ? atis.dep || atis.code : "";
    this.set("an", "A / " + esc(arrCode || "-") + (IdsView.atisTime(atisText) ? "&nbsp;&nbsp;" + IdsView.atisTime(atisText) : "") +
      '<span class="is-icao">' + esc(icao) + "</span>");
    this.set("app", ops || (sup && sup.approach) ? esc((sup && sup.approach) || IdsView.approachCode(atisText)) + " " + esc(arrIds.join("/")) : '<span class="is-dim">NO FEED</span>');
    this.set("metar", this.metar && this.metar.raw ? "METAR " + esc(this.metar.raw) : '<span class="is-dim">METAR ' + esc(icao) + " LOADING...</span>");
    var z = VatflowDraw.zulu(VatflowDraw.zuluNow());
    this.f.clock.textContent = z.hh + ":" + z.mm + ":" + z.ss;
    this.set("aw", wind ? "AW " + esc(IdsView.awText(wind)) : "AW ---");

    // flow boxes
    var st = VatflowStore.get("STRIPS_" + icao, null), strips = st && st.strips;
    this.set("apreq", lines(IdsView.releaseLines(strips, "REL")));
    this.set("edct", lines(IdsView.releaseLines(strips, "EDCT")));
    this.set("hold", lines(hub ? IdsView.holdLines(hub.groundStops) : [], hub ? "" : "HUB..."));
    this.set("rest", lines(hub ? IdsView.restrictionsFor(restr, icao, lid).slice(0, 6).map(function (x) { return esc(x.restriction); }) : []));

    // NOTAMs / closures: from the VATSIM ATIS while one is online (the IDS must match what pilots hear);
    // the real FAA D-ATIS only when the field has no VATSIM ATIS
    var atisTexts = atis ? (atis.texts && atis.texts.length ? atis.texts : atisText ? [atisText] : []) : [];
    if (!atisTexts.length) atisTexts = (this.datis || []).map(function (d) { return d.datis; });
    this.set("sum", esc(IdsView.atisFlags(atisTexts.join(" "))) || "&nbsp;");
    var nl = sup ? sup.notams.slice() : [];
    if (typeof VatflowClosures !== "undefined") {
      var cl = VatflowClosures.load(icao);
      Object.keys(cl.rwys || {}).forEach(function (r) { if (cl.rwys[r]) nl.push("RWY " + r + " CLSD"); });
      var tw = {};
      (cl.twys || []).forEach(function (t) { var id = String(t.id || t.ref || "").toUpperCase(); if (id && !tw[id]) { tw[id] = true; nl.push("TWY " + id + " CLSD"); } });
    }
    var have = {};
    nl.forEach(function (x) { have[x] = true; });
    IdsView.notamLines(atisTexts).forEach(function (x) { if (!have[x]) { have[x] = true; nl.push(x); } });
    this.set("not", lines(nl.slice(0, 14).map(esc)));

    this.set("letter", esc(depCode || "-"));
    this.set("spl", lines(IdsView.splitLines(ops && ops.ctl, sup && sup.splits)));
    var rules = shared ? shared.sidRules : {};
    this.set("dsp", lines(IdsView.depSplit(depIds, seq && seq.sids, rules, seq).map(function (x) {
      return '<span class="is-rw">' + esc(x.id) + "</span> " + esc(x.dirs); })));
    this.set("tri", lines(IdsView.tripleLines(arrIds, depIds, sup)));
    var rnav = sup && sup.rnav !== "auto" ? sup.rnav === "on" : seq && seq.sids && seq.sids.some(function (g) { return g.rnav; });
    this.set("asx", lines([esc((sup && sup.flow) || IdsView.flowOf(es, depIds) || "--")]) + (rnav ? '<div class="is-rnav">RNAV SIDS</div>' : ""));

    // departure intervals
    this.set("grid", this.gridHtml(seq, now));
  };

  /** The DEPARTURE INTERVALS rows: a blue direction tab per group, then count + gate, trail, last departure. */
  IdsView.prototype.gridHtml = function (seq, now) {
    var icao = this.cfg.icao, opsHist = VatflowStore.get("OPS_" + icao, null);
    if (!seq) return '<div class="is-gmsg">WAITING FOR THE STRIP BAYS\' FEED</div>';
    var g = IdsView.intervalGroups(seq, opsHist && opsHist.deps, this.hub ? this.hub.restrictions : null, now, this.sup && this.sup.intervals);
    var total = 0;
    DIRS.forEach(function (d) { total += Math.max(1, Math.min(g[d].length, 7)); });
    if (!seq.sids || !seq.sids.length) {
      if (total <= 4 && !DIRS.some(function (d) { return g[d].length; })) {
        return '<div class="is-gmsg">' + (seq.nav ? "NO SIDS FOR " + esc(icao) + " - DEPARTURE FIXES SHOW AS THEY TAXI" : "LOADING NAV DATA...") + "</div>";
      }
    }
    // the N / W / S / E tabs all get one letter size, the largest that fits a one-row group (Matt 2026-12-27:
    // a size per group, and letters wider than the tab, looked bad)
    var rowH = Math.max(18, Math.min(34, Math.floor(452 / total))), fs = Math.round(rowH * 0.66), tabFs = Math.min(28, Math.round(rowH * 0.8)), h = "";
    DIRS.forEach(function (d) {
      var list = g[d].slice(0, 7), n = Math.max(1, list.length);
      h += '<div class="is-grp" style="height:' + n * rowH + 'px"><div class="is-tab" style="font-size:' + tabFs + 'px">' + d + "</div><div class=\"is-rows\">";
      if (!list.length) h += '<div class="is-row" style="height:' + rowH + "px;font-size:" + fs + 'px"><div class="is-fix"></div><div class="is-iv"></div><div class="is-lastd"></div></div>';
      list.forEach(function (r) {
        h += '<div class="is-row" style="height:' + rowH + "px;font-size:" + fs + 'px"><div class="is-fix"><span class="is-n">' + r.count + "</span>" + esc(r.sid) +
          '</div><div class="is-iv">' + esc(r.trail) + '</div><div class="is-lastd">' +
          (r.last ? esc(r.last.cs) + ' <span class="is-ago">' + VatflowDepSeq.mmss(r.last.ago) + "</span>" : "") + "</div></div>";
      });
      h += "</div></div>";
    });
    return h;
  };

  return IdsView;
})();
// In the sim this view runs inside the screen host (Screen/Screen.js).
