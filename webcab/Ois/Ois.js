/*
 * VATFLOW Tower Cab - VATUSA OIS (an app on any screen: MENU > VATUSA OIS; turned on / off on
 * TOWER SETUP with the [X] OIS chip).
 *
 * The vZDC Operational Information System (api-ois.vzdc.org, "VATUSA Event Operational
 * Information System") as the tower sees it:
 *   TMU           ground stops, ground delay programs (GDP) and arrival rate programs
 *   RESTRICTIONS  the NTML restrictions (MIT / MINIT ...), raw line + plain English
 *   FCA           Flow Constrained Areas in force, and the RELEASE times (CFR / EDCT) and
 *                 metered crossing of every FCA flight departing the cab's airport
 * Anything naming the cab's airport (or its ARTCC, as requesting / providing facility or a
 * ground stop's departure scope) is listed first and drawn amber; a ground stop or GDP AT the
 * cab's airport puts a red / amber banner on top.
 *
 * Data: the OIS's public reads need no key, but the OIS sends no CORS header, which the sim's
 * screens need. So it is read through the VATFLOW hub (vatflow-hub /hub/ois: the public board,
 * the live FCAs and their traffic, with CORS, cached 30 s), and straight from the OIS only if
 * the hub cannot be reached (board + FCA list, no release times; works in a browser with CORS
 * turned off, not in the sim). Read again every 30 s.
 */
var OisView = (function () {
  var REFRESH_MS = 30 * 1000;
  var HUB = "https://vatflow-hub-production.up.railway.app/hub/ois?airport=";
  var OIS = "https://api-ois.vzdc.org/api/v1/";
  var TABS = [["all", "ALL"], ["tmu", "TMU"], ["rst", "RESTRICTIONS"], ["fca", "FCA / RELEASES"]];

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function arr(v) { return v && v.length !== undefined && typeof v !== "string" ? v : []; }

  /** OIS on / off (TOWER SETUP), kept per user; on by default. */
  function enabled() { return typeof VatflowStore === "undefined" || VatflowStore.get("OIS_ON", true) !== false; }

  /** "2026-11-30T15:40:00Z" -> "1540Z"; "1540" -> "1540Z"; "" for nothing. */
  function zulu(t) {
    if (!t) return "";
    var s = String(t), m = /T(\d\d):(\d\d)/.exec(s);
    if (m) return m[1] + m[2] + "Z";
    m = /^(\d\d):?(\d\d)/.exec(s);
    return m ? m[1] + m[2] + "Z" : s.toUpperCase();
  }

  function fcaLive(f) { return !!(f && f.enabled && (!f.event_id || f.event_status === "published")); }

  /** Raw OIS answers -> the hub's shape (the fallback when the hub is down; no release times). */
  function fromOis(board, fcas) {
    board = board || {};
    return {
      ok: true, asOf: board.as_of || null, direct: true,
      groundStops: arr(board.ground_stops), gdps: arr(board.gdps), programs: arr(board.programs), restrictions: arr(board.restrictions),
      fcas: arr(fcas).filter(fcaLive).map(function (f) {
        return { id: f.id, name: f.name, artcc: f.artcc || "", dests: arr(f.dests), origins: arr(f.origins), fixes: arr(f.fixes),
          mode: f.mode, rate: f.rate, mit: f.mit, minFl: f.min_fl == null ? null : f.min_fl, maxFl: f.max_fl == null ? null : f.max_fl,
          event: !!f.event_id, count: null };
      }),
      releases: []
    };
  }

  /** The hub's answer, checked (throws if it is not one). */
  function fromHub(text) {
    var j = JSON.parse(text);
    if (!j || !j.ok) throw new Error(j && j.error ? j.error : "bad hub answer");
    ["groundStops", "gdps", "programs", "restrictions", "fcas", "releases"].forEach(function (k) { j[k] = arr(j[k]); });
    return j;
  }

  /** Does free text (a restriction line, a scope) name the airport or the ARTCC? */
  function names(text, ids) {
    var t = " " + String(text || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ") + " ";
    for (var i = 0; i < ids.length; i++) if (ids[i] && t.indexOf(" " + ids[i] + " ") >= 0) return true;
    return false;
  }

  /**
   * The data sorted and marked for the cab: { banner: [{ cls, text }], gs, gdp, prog, rst, fca, rel }
   * (each row { mine, ... }); ours = { icao, lid, artcc }.
   */
  function digest(d, ours) {
    var icao = ours.icao || "", ids = [icao, ours.lid || (icao.length === 4 && icao.charAt(0) === "K" ? icao.slice(1) : "")];
    var fac = ours.artcc ? [ours.artcc] : [];
    var out = { banner: [], gs: [], gdp: [], prog: [], rst: [], fca: [], rel: arr(d.releases) };
    function mineFirst(a, b) { return (b.mine ? 1 : 0) - (a.mine ? 1 : 0); }
    arr(d.groundStops).forEach(function (g) {
      var here = g.airport === icao, from = !here && fac.length && names(g.scope, fac);
      out.gs.push({ mine: here || from, here: here, from: from, g: g });
      if (here) out.banner.push({ cls: "red", text: "GROUND STOP " + icao + (g.until ? " UNTIL " + zulu(g.until) : " UNTIL FURTHER NOTICE") + (g.scope ? "  (FROM " + g.scope + ")" : "") });
      else if (from) out.banner.push({ cls: "amber", text: "GROUND STOP " + g.airport + ": " + ours.artcc + " DEPARTURES HELD" + (g.until ? " UNTIL " + zulu(g.until) : "") });
    });
    arr(d.gdps).forEach(function (g) {
      var here = g.airport === icao, from = !here && (!g.scope || (fac.length && names(g.scope, fac)));
      out.gdp.push({ mine: here, from: from, g: g });
      if (here) out.banner.push({ cls: "amber", text: "GDP " + icao + " AAR " + g.aar + " " + zulu(g.start_time) + "-" + zulu(g.end_time) + "  AVG " + g.avg_delay_min + " MIN" });
    });
    arr(d.programs).forEach(function (p) { out.prog.push({ mine: p.icao === icao, p: p }); });
    arr(d.restrictions).forEach(function (r) {
      out.rst.push({ mine: names(r.restriction, ids) || (fac.length > 0 && (r.requesting === ours.artcc || r.providing === ours.artcc)), r: r });
    });
    arr(d.fcas).forEach(function (f) {
      var mine = (f.origins || []).indexOf(icao) >= 0 || (fac.length > 0 && f.artcc === ours.artcc);
      out.fca.push({ mine: mine, f: f, n: out.rel.filter(function (r) { return r.fcaId === f.id; }).length });
    });
    [out.gs, out.gdp, out.prog, out.rst, out.fca].forEach(function (a) { a.sort(mineFirst); });
    return out;
  }

  function OisView(el, cfg) {
    this.el = el;
    this.cfg = cfg;
    this.data = undefined;      // undefined: not loaded yet
    this.err = null;
    this.at = 0;
    this.tab = (typeof VatflowStore !== "undefined" && VatflowStore.get("OIS_TAB", "all")) || "all";
    this.page = 0;
    this.artcc = cfg.artcc || null;
    var tabs = "";
    TABS.forEach(function (t) { tabs += '<div class="oi-tab" data-k="' + t[0] + '">' + t[1] + "</div>"; });
    el.innerHTML = '<div class="oi-root"><div class="oi-top"><span class="oi-title">VATUSA OIS</span><span class="oi-apt"></span>' +
      '<span class="oi-time"></span></div><div class="oi-banner"></div><div class="oi-tabs">' + tabs +
      '<div class="oi-pg" data-k="up">▲</div><div class="oi-pg" data-k="dn">▼</div></div>' +
      '<div class="oi-body"></div><div class="oi-foot"></div></div>';
    this.f = { apt: el.querySelector(".oi-apt"), time: el.querySelector(".oi-time"), body: el.querySelector(".oi-body"),
      banner: el.querySelector(".oi-banner"), tabs: el.querySelector(".oi-tabs"), foot: el.querySelector(".oi-foot") };
    this.last = "";
    var self = this;
    this.f.tabs.addEventListener("mouseup", function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      var k = ev.target && ev.target.getAttribute && ev.target.getAttribute("data-k");
      if (!k) return;
      if (k === "up") self.page = Math.max(0, self.page - 1);
      else if (k === "dn") self.page++;
      else { self.tab = k; self.page = 0; if (typeof VatflowStore !== "undefined") VatflowStore.set("OIS_TAB", k); }
      self.render();
    });
    if (!this.artcc && typeof VatflowVnas !== "undefined" && VatflowVnas.artccFor) {
      try { VatflowVnas.artccFor(cfg.icao, function (a) { if (a) { self.artcc = a; self.render(); } }); } catch (e) { /* no vNAS: airport only */ }
    }
  }

  OisView.zulu = zulu;
  OisView.digest = digest;
  OisView.fromHub = fromHub;
  OisView.fromOis = fromOis;
  OisView.enabled = enabled;
  OisView.hubUrl = function (cfg) { return (cfg.oisHub || HUB) + encodeURIComponent(cfg.icao || ""); };

  OisView.prototype.start = function () {
    var self = this;
    function done(err, data) {
      if (err) self.err = err.message || String(err);
      else { self.err = null; self.data = data; self.at = Date.now(); }
      self.render();
      setTimeout(tick, err ? 20000 : REFRESH_MS);
    }
    function direct(hubErr) {
      VatflowFeed.httpGet(OIS + "public/board", function (e1, b) {
        if (e1) { done(new Error("hub " + (hubErr.message || hubErr) + ", OIS " + (e1.message || e1))); return; }
        VatflowFeed.httpGet(OIS + "flow/fcas", function (e2, f) {
          try { done(null, fromOis(JSON.parse(b), e2 ? [] : JSON.parse(f))); } catch (e) { done(e); }
        });
      });
    }
    function tick() {
      if (!enabled()) { self.render(); setTimeout(tick, 5000); return; }        // turned off: no requests
      VatflowFeed.httpGet(OisView.hubUrl(self.cfg), function (err, text) {
        var data;
        if (!err) { try { data = fromHub(text); } catch (e) { err = e; } }
        if (!err) done(null, data); else direct(err);
      });
    }
    tick();
  };

  function row(mine, l1, l2) {
    return '<div class="oi-row' + (mine ? " oi-mine" : "") + '"><div class="oi-l1">' + l1 + "</div>" + (l2 ? '<div class="oi-l2">' + l2 + "</div>" : "") + "</div>";
  }
  /** A section: { title, rows: [html], empty } (rows drawn by draw(), paged on the tabs). */
  function sec(title, rows, empty) { return { title: title, rows: rows, empty: empty }; }
  function head(s, n) { return '<div class="oi-sh">' + s.title + '<span class="oi-n">' + n + "</span></div>"; }
  /** Sections -> html; per: rows per page (0: all), page: which page. Returns { html, pages }. */
  function draw(secs, per, page) {
    var total = 0, html = "", at = 0;
    secs.forEach(function (s) { total += s.rows.length; });
    var pages = per ? Math.max(1, Math.ceil(total / per)) : 1;
    page = Math.min(page, pages - 1);
    var lo = per ? page * per : 0, hi = per ? lo + per : Infinity;
    secs.forEach(function (s) {
      var rows = s.rows.filter(function (r, i) { return at + i >= lo && at + i < hi; });
      if (rows.length || (!s.rows.length && (page === 0 || !per))) html += head(s, s.rows.length) + (s.rows.length ? rows.join("") : '<div class="oi-empty">' + s.empty + "</div>");
      at += s.rows.length;
    });
    return { html: html, pages: pages, page: page };
  }
  function fl(v) { return v == null ? "" : "FL" + (v < 100 ? "0" : "") + v; }

  function tmuRows(g) {
    var rows = [];
    g.gs.forEach(function (x) {
      var s = x.g;
      rows.push(row(x.mine, '<span class="oi-tag red">GS</span><b>' + esc(s.airport) + "</b><span>UNTIL " + (s.until ? zulu(s.until) : "FURTHER NOTICE") + "</span>",
        "DEPARTURES FROM " + (s.scope ? esc(s.scope) : "ALL AIRPORTS") + (x.from ? "  - INCLUDES YOU" : "")));
    });
    g.gdp.forEach(function (x) {
      var s = x.g;
      rows.push(row(x.mine, '<span class="oi-tag amber">GDP</span><b>' + esc(s.airport) + "</b><span>AAR " + s.aar + "</span><span>" + zulu(s.start_time) + "-" + zulu(s.end_time) + "</span>" +
        (s.over_capacity ? '<span class="oi-red">OVER CAPACITY</span>' : ""),
        "AVG " + s.avg_delay_min + " / MAX " + s.max_delay_min + " MIN  " + s.controlled + " CONTROLLED  DEMAND " + s.demand_60min + "/H  SCOPE " + (s.scope ? esc(s.scope) : "ALL") +
        (s.exempt_airborne ? "  AIRBORNE EXEMPT" : "")));
    });
    g.prog.forEach(function (x) {
      var p = x.p, gates = arr(p.gates).map(function (r) { return esc(r.name) + (r.mit ? " " + r.mit + "MIT" : r.trail ? " " + r.trail + "MINIT" : ""); });
      rows.push(row(x.mine, '<span class="oi-tag blue">RATE</span><b>' + esc(p.icao) + "</b><span>AAR " + p.aar + "</span><span>" +
        (p.mit ? p.mit + " MIT" : p.trail ? p.trail + " MINIT" : "") + "</span>" + (p.over_capacity ? '<span class="oi-red">OVER CAPACITY</span>' : ""),
        (p.active_until ? "UNTIL " + zulu(p.active_until) + "  " : "") + "DEMAND " + p.demand_60min + "/H" + (p.jets_only ? "  JETS ONLY" : "") +
        (gates.length ? "  GATES " + gates.join(", ") : "")));
    });
    return rows;
  }
  function rstRows(g) {
    return g.rst.map(function (x) {
      var r = x.r;
      return row(x.mine, "<b>" + esc(r.restriction) + "</b>", esc(r.requesting) + "←" + esc(r.providing) + "  " + zulu(r.start_time) + "-" +
        (r.stop_time ? zulu(r.stop_time) : "UFN") + (r.decoded ? '  <span class="oi-dec">' + esc(r.decoded) + "</span>" : ""));
    });
  }
  function relRows(g) {
    return g.rel.map(function (r) {
      var t = r.edct ? '<span class="oi-rel">REL ' + zulu(r.edct) + "</span>" : r.status === "ground" ? '<span class="oi-prop">NO RELEASE</span>' : '<span class="oi-dim">AIRBORNE</span>';
      return row(true, "<b>" + esc(r.callsign) + '</b><span class="oi-dim">' + esc(r.type) + "</span><span>" + esc(r.arr) + "</span>" + t,
        esc(r.fca) + (r.seq ? "  #" + r.seq : "") + "  CROSS " + (zulu(r.crossTime) || "-") + (r.delayMin ? "  +" + r.delayMin + " MIN" : ""));
    });
  }
  function fcaRows(g) {
    return g.fca.map(function (x) {
      var f = x.f, lim = f.mode === "mit" ? f.mit + " MIT" : f.rate + "/H";
      return row(x.mine, "<b>" + esc(f.name) + "</b><span>" + lim + "</span>" + (f.count != null ? '<span class="oi-dim">' + f.count + " FLT</span>" : "") +
        (x.n ? '<span class="oi-rel">' + x.n + " FROM YOU</span>" : ""),
        (f.artcc ? esc(f.artcc) + "  " : "") + (f.dests.length ? "TO " + esc(f.dests.join(" ")) : "ALL DESTS") +
        (f.origins.length ? "  FROM " + esc(f.origins.join(" ")) : "") + (f.minFl != null || f.maxFl != null ? "  " + fl(f.minFl) + "-" + fl(f.maxFl) : "") + (f.event ? "  EVENT" : ""));
    });
  }

  OisView.prototype.ours = function () { return { icao: this.cfg.icao, lid: this.cfg.lid, artcc: this.artcc }; };

  OisView.prototype.render = function () {
    var f = this.f, d = this.data, html, foot = "", banner = "";
    var tabs = f.tabs.querySelectorAll(".oi-tab");
    for (var i = 0; i < tabs.length; i++) tabs[i].className = "oi-tab" + (tabs[i].getAttribute("data-k") === this.tab ? " on" : "");
    var pg = f.tabs.querySelectorAll(".oi-pg");
    for (var j = 0; j < pg.length; j++) pg[j].style.visibility = this.tab === "all" ? "hidden" : "visible";
    if (!enabled()) html = '<div class="oi-msg">VATUSA OIS IS OFF<br>TURN IT ON IN TOWER SETUP ([X] OIS)</div>';
    else if (d === undefined) html = '<div class="oi-msg">' + (this.err ? "OIS: " + esc(this.err.toUpperCase()) + "<br>TRYING AGAIN" : "LOADING VATUSA OIS...") + "</div>";
    else {
      var g = digest(d, this.ours()), parts;
      g.banner.forEach(function (b) { banner += '<div class="oi-bn ' + b.cls + '">' + esc(b.text) + "</div>"; });
      var tmu = tmuRows(g), rst = rstRows(g), rel = relRows(g), fca = fcaRows(g), out;
      var relNote = d.direct ? "RELEASE TIMES NEED THE VATFLOW HUB (NOT REACHABLE)" : "NO FCA FLIGHTS FROM " + esc(this.cfg.icao);
      var S = {
        tmu: sec("GROUND STOPS / GDP / RATE PROGRAMS", tmu, "NO GROUND STOPS, GDPS OR RATE PROGRAMS"),
        rst: sec("RESTRICTIONS", rst, "NO RESTRICTIONS"),
        rel: sec("RELEASES FROM " + esc(this.cfg.icao), rel, relNote),
        fca: sec("FCAS IN FORCE", fca, "NO FCAS IN FORCE")
      };
      if (this.tab === "all") {
        // ALL: what concerns this airport first, a few rows of each (the tabs list everything)
        var cut = function (s, n) {
          var mine = s.rows.filter(function (r) { return r.indexOf("oi-mine") > 0; });
          var show = (mine.length > n ? mine : mine.concat(s.rows.filter(function (r) { return r.indexOf("oi-mine") < 0; }))).slice(0, n);
          if (s.rows.length > show.length) show.push('<div class="oi-more">+' + (s.rows.length - show.length) + " MORE ON THE TAB</div>");
          return { title: s.title, rows: show, empty: s.empty, n: s.rows.length };
        };
        var col = function (list) {
          return '<div class="oi-col">' + list.map(function (s) { return head(s, s.n) + (s.n ? s.rows.join("") : '<div class="oi-empty">' + s.empty + "</div>"); }).join("") + "</div>";
        };
        html = '<div class="oi-cols">' + col([cut(S.tmu, 3), cut(S.rst, 4)]) + col([cut(S.rel, 5), cut(S.fca, 3)]) + "</div>";
      } else {
        out = draw(this.tab === "tmu" ? [S.tmu] : this.tab === "rst" ? [S.rst] : [S.rel, S.fca], 9, this.page);
        this.page = out.page;
        html = out.html;
        if (out.pages > 1) foot = "PAGE " + (out.page + 1) + "/" + out.pages + " (\u25B2\u25BC)  ";
      }
      foot += (d.direct ? "STRAIGHT FROM THE OIS (HUB DOWN)" : "VIA VATFLOW HUB") + "  -  " + (this.artcc ? esc(this.artcc) + " / " : "") + esc(this.cfg.icao) + " ITEMS IN AMBER";
    }
    if (html !== this.last) { f.body.innerHTML = html; this.last = html; }
    if (banner !== this.lastBanner) { f.banner.innerHTML = banner; f.banner.style.display = banner ? "block" : "none"; this.lastBanner = banner; }
    f.foot.textContent = foot.replace(/&amp;/g, "&");
    f.apt.textContent = this.cfg.icao || "";
    f.time.textContent = d && d.asOf ? "AS OF " + zulu(d.asOf) + (this.err ? "  (OLD: " + this.err.toUpperCase() + ")" : "") : "";
  };

  return OisView;
})();
