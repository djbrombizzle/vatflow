/*
 * VATFLOW Tower Cab - departure sequence screens (apps on any screen's MENU):
 *
 *   DEP SEQ    each departure runway's queue in the VATFLOW Taxi Sequencer's order: who goes
 *              next, their departure fix (SID + next fix, in the fix's colour: its bearing from
 *              the field), the first fix of their SID off that runway (right), the interval each
 *              needs behind the one ahead (DIV 1 mile on diverging courses or runway separation,
 *              TRL 3 miles in trail, WAKE 2 / 3 minutes behind a heavy / super); UP marks someone
 *              moved ahead of first come, first served. No countdowns. Underneath, the fixes still
 *              closed behind a departure.
 *   DEP TIMER  one panel per departure runway: the time since the last takeoff roll and the
 *              countdown until the next aircraft in the sequence has its interval behind it
 *              (amber), then RELEASE (green).
 *
 * Both draw the sequence the strip bay feed works out every 20 s (common/dep-seq.js, kept as
 * DEPSEQ_<ICAO>); DEP TIMER counts down between updates. Tap a row / panel to pick that aircraft on the
 * radars and strips (VatflowOps.select). DEP SEQ's RWY CONFIG chip opens the runway configuration (RwyConfigView, below).
 */
var DepSeqView = (function () {
  var MAX_COLS = 3;

  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function mmss(s) { return VatflowDepSeq.mmss(s); }
  function wakeMark(w) { return w === "super" ? " J" : w === "heavy" ? " H" : ""; }

  /** "WAKE 2:00", "TRL 3NM", "DIV 1NM", "RWY SEP" for a row's interval. */
  function interval(r) {
    if (!r || r.kind === "first" || !r.sec) return "";
    if (r.kind === "wake") return "WAKE " + mmss(r.sec);
    if (r.rule === "3-9-6a") return "RWY SEP " + mmss(r.sec);
    if (r.kind === "diverge") return "DIV 1NM";
    if (r.kind === "simul") return "SIMUL";
    return "TRL 3NM";
  }

  /** The runways worth a column: those with a queue or a recent departure, else the first ones. */
  function columns(m) {
    var busy = m.runways.filter(function (r) { return r.rows.length || r.last; });
    return (busy.length ? busy : m.runways).slice(0, MAX_COLS);
  }

  function DepSeqView(el, cfg) {
    this.el = el;
    this.cfg = cfg;
    this.last = "";
    this.hits = {};
    el.innerHTML = '<div class="dq-root"><div class="dq-top"><span class="dq-title">DEP SEQ</span><span class="dq-icao"></span>' +
      '<span class="dq-rwys"></span><span class="dq-taxi"></span><span class="dq-cfg">RWY CONFIG</span><span class="dq-zulu"></span></div><div class="dq-body"></div>' +
      '<div class="dq-fixes"></div><div class="dq-foot">VATFLOW TAXI SEQUENCER - INTERVALS PER FAA JO 7110.65 (DIV 1 NM / RWY SEP, ' +
      'TRL 3 NM, WAKE 2-3 MIN) - TAP A ROW TO PICK IT ON THE RADARS</div></div>';
    var q = function (c) { return el.querySelector(c); };
    this.f = { icao: q(".dq-icao"), rwys: q(".dq-rwys"), taxi: q(".dq-taxi"), zulu: q(".dq-zulu"), body: q(".dq-body"), fixes: q(".dq-fixes") };
    var self = this;
    // RWY CONFIG chip: the runway configuration screen over the sequence until DONE
    this.cfgView = null;
    var doc = el.ownerDocument || document, pane = doc.createElement("div");
    pane.className = "dq-cfgpane";
    pane.style.display = "none";
    el.appendChild(pane);
    q(".dq-cfg").addEventListener("mouseup", function () {
      if (!self.cfgView) self.cfgView = new RwyConfigView(pane, self.cfg, function () { pane.style.display = "none"; });
      pane.style.display = "block";
      self.cfgView.render(true);
    });
    this.pane = pane;
    this.f.body.addEventListener("mouseup", function (ev) {
      var t = ev.target;
      while (t && t !== self.f.body && !(t.getAttribute && t.getAttribute("data-cs"))) t = t.parentNode;
      var cs = t && t.getAttribute ? t.getAttribute("data-cs") : null;
      if (cs && typeof VatflowOps !== "undefined") VatflowOps.select(VatflowOps.selected() === cs ? null : cs);
    });
  }

  DepSeqView.interval = interval;
  DepSeqView.columns = columns;

  /** The HTML of the sequence at time now (ms). */
  DepSeqView.html = function (m, now, sel) {
    if (!m) return '<div class="dq-msg">WAITING FOR THE DEPARTURE SEQUENCE<br>(WORKED OUT WITH THE STRIP BAYS\' FEED EVERY 20 S)</div>';
    var el = Math.max(0, (now - m.at) / 1000), cols = columns(m), h = "";
    if (!cols.length) return '<div class="dq-msg">NO RUNWAYS KNOWN FOR ' + esc(m.icao) + "</div>";
    cols.forEach(function (rw) {
      h += '<div class="dq-col" style="width:' + Math.floor(100 / cols.length) + '%"><div class="dq-rh">RWY ' + esc(rw.id) +
        '<span class="dq-n">' + rw.rows.length + " IN SEQ" + (rw.saved >= 30 ? " - SAVES " + mmss(rw.saved) : "") + "</span></div>";
      if (rw.last) {
        h += '<div class="dq-last">LAST <b>' + esc(rw.last.cs) + "</b> " + esc(rw.last.type) + wakeMark(rw.last.wake) +
          ' <span style="color:' + rw.last.color + '">' + esc(rw.last.label) + "</span> " + mmss(rw.last.ago + el) + " AGO</div>";
      } else h += '<div class="dq-last dq-dim">NO DEPARTURE IN THE LAST 4 MIN</div>';
      if (!rw.rows.length) h += '<div class="dq-empty">NOBODY TAXIING FOR ' + esc(rw.id) + "</div>";
      rw.rows.forEach(function (r) {
        h += '<div class="dq-row' + (sel === r.cs ? " dq-sel" : "") + '" data-cs="' + esc(r.cs) + '"><div class="dq-l1"><span class="dq-num">' + r.n +
          '</span><span class="dq-cs">' + esc(r.cs) + '</span><span class="dq-type">' + esc(r.type) + wakeMark(r.wake) + "</span>" +
          (r.jumped ? '<span class="dq-up">UP</span>' : "") + '<span class="dq-t">' + esc(r.first || "") + "</span></div>" +
          '<div class="dq-l2"><span class="dq-fix" style="color:' + r.color + ";border-left-color:" + r.color + '">' + esc(r.label) + "</span>" +
          '<span class="dq-iv dq-' + r.kind + '">' + interval(r) + (r.held ? " FIX HELD" : "") + "</span></div></div>";
      });
      h += "</div>";
    });
    return h;
  };

  DepSeqView.prototype.render = function () {
    if (this.cfgView && this.pane.style.display !== "none") this.cfgView.render();
    var now = Date.now(), m = VatflowDepSeq.stored(this.cfg.icao, now), f = this.f;
    var ops = VatflowStore.get("TWROPS_" + this.cfg.icao, null);
    var sel = typeof VatflowOps !== "undefined" ? VatflowOps.selected() : null;
    var html = DepSeqView.html(m, now, sel);
    if (html !== this.last) { f.body.innerHTML = html; this.last = html; }
    f.icao.textContent = this.cfg.icao;
    f.rwys.textContent = m ? "DEP " + m.depIds.join(" ") + (m.depSrc ? " (" + m.depSrc + ")" : "") + (m.nav ? "" : "  NAV DATA LOADING") : "";
    f.taxi.textContent = ops && ops.taxi && ops.taxi.avg ? "TAXI OUT " + mmss(ops.taxi.avg) : "";
    var z = VatflowDraw.zulu(VatflowDraw.zuluNow());
    f.zulu.textContent = z.hh + z.mm + ":" + z.ss + "Z";
    var fx = "";
    if (m) {
      var el = (now - m.at) / 1000;
      for (var k in m.fixClocks) {
        var left = m.fixClocks[k] - el;
        if (left > 0) fx += '<span class="dq-fc">' + esc(k) + "</span>";
      }
    }
    fx = fx ? '<span class="dq-fh">FIXES CLOSED (3 NM IN TRAIL)</span>' + fx : '<span class="dq-fh">ALL DEPARTURE FIXES OPEN</span>';
    if (fx !== this.lastFx) { f.fixes.innerHTML = fx; this.lastFx = fx; }
  };

  return DepSeqView;
})();

var DepTimerView = (function () {
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function mmss(s) { return VatflowDepSeq.mmss(s); }

  /**
   * One runway's timer at el seconds after the sequence was worked out:
   * {since (s since the last roll or null), next (row or null), left (s until next may roll), state: "wait" | "go" | "idle"}
   */
  function timer(rw, el) {
    var since = rw.last ? rw.last.ago + el : null, next = rw.rows[0] || null, left = 0;
    if (next) {
      if (since !== null && next.sec) left = next.sec - since;
      if (next.held) left = Math.max(left, next.t - el);
    }
    return { since: since, next: next, left: Math.max(0, Math.round(left)), state: !next ? "idle" : left > 0.5 ? "wait" : "go" };
  }

  function DepTimerView(el, cfg) {
    this.el = el;
    this.cfg = cfg;
    this.last = "";
    el.innerHTML = '<div class="dt-root"><div class="dq-top"><span class="dq-title">DEP TIMER</span><span class="dq-icao"></span>' +
      '<span class="dq-rwys"></span><span class="dq-zulu"></span></div><div class="dt-body"></div></div>';
    var q = function (c) { return el.querySelector(c); };
    this.f = { icao: q(".dq-icao"), rwys: q(".dq-rwys"), zulu: q(".dq-zulu"), body: q(".dt-body") };
    var self = this;
    this.f.body.addEventListener("mouseup", function (ev) {
      var t = ev.target;
      while (t && t !== self.f.body && !(t.getAttribute && t.getAttribute("data-cs"))) t = t.parentNode;
      var cs = t && t.getAttribute ? t.getAttribute("data-cs") : null;
      if (cs && typeof VatflowOps !== "undefined") VatflowOps.select(cs);
    });
  }

  DepTimerView.timer = timer;

  DepTimerView.html = function (m, now) {
    if (!m) return '<div class="dq-msg">WAITING FOR THE DEPARTURE SEQUENCE<br>(WORKED OUT WITH THE STRIP BAYS\' FEED EVERY 20 S)</div>';
    var el = Math.max(0, (now - m.at) / 1000), cols = DepSeqView.columns(m), h = "";
    cols.forEach(function (rw) {
      var t = timer(rw, el), n = t.next;
      h += '<div class="dt-pan dt-' + t.state + '"' + (n ? ' data-cs="' + esc(n.cs) + '"' : "") + ' style="height:' + Math.floor(100 / cols.length) + '%">' +
        '<div class="dt-rwy">' + esc(rw.id) + "</div>" +
        '<div class="dt-big">' + (t.state === "wait" ? mmss(t.left) : t.state === "go" ? "RELEASE" : (t.since !== null ? mmss(t.since) : "--:--")) + "</div>" +
        '<div class="dt-info">';
      if (n) {
        h += '<div class="dt-next">NEXT <b>' + esc(n.cs) + "</b> " + esc(n.type) + ' <span style="color:' + n.color + '">' + esc(n.label) + "</span></div>" +
          '<div class="dt-why">' + (rw.last ? esc(DepSeqView.interval(n) || "NO INTERVAL") + " BEHIND " + esc(rw.last.cs) + " " + esc(rw.last.type) +
            (rw.last.wake === "heavy" ? " (HEAVY)" : rw.last.wake === "super" ? " (SUPER)" : "") : "NO DEPARTURE AHEAD") + (n.held ? " - FIX HELD" : "") + "</div>";
      } else h += '<div class="dt-next dq-dim">NOBODY IN SEQUENCE</div>';
      h += '<div class="dt-since">' + (t.since !== null ? "SINCE LAST ROLL " + mmss(t.since) + " (" + esc(rw.last.cs) + ")" : "NO DEPARTURE IN THE LAST 4 MIN") +
        (rw.rows.length > 1 ? " - THEN " + rw.rows.slice(1, 4).map(function (r) { return esc(r.cs); }).join(" ") : "") + "</div></div></div>";
    });
    return h || '<div class="dq-msg">NO DEPARTURE RUNWAYS</div>';
  };

  DepTimerView.prototype.render = function () {
    var now = Date.now(), m = VatflowDepSeq.stored(this.cfg.icao, now), f = this.f;
    var html = DepTimerView.html(m, now);
    if (html !== this.last) { f.body.innerHTML = html; this.last = html; }
    f.icao.textContent = this.cfg.icao;
    f.rwys.textContent = m ? "DEP " + m.depIds.join(" ") + (m.depSrc ? " (" + m.depSrc + ")" : "") : "";
    var z = VatflowDraw.zulu(VatflowDraw.zuluNow());
    f.zulu.textContent = z.hh + z.mm + ":" + z.ss + "Z";
  };

  return DepTimerView;
})();
/*
 * RWY CONFIG (its own app on any screen's MENU, and the RWY CONFIG chip on DEP SEQ): the controller
 * sets the runway configuration for this cab, kept as RWYCFG_<ICAO> (VatflowDepSeq.cabConfig). It
 * overrides the vatflow.io Tower SUP desk until the desk's runways are changed again, then it is AUTO:
 *
 *   DEPARTURES / ARRIVALS   tap runways to use them (AUTO = back to the vatflow.io Tower SUP desk, the ATIS, the wind)
 *   SID RUNWAYS             per SID, the runway its departures go to (AUTO = the SUP desk's rule, else the
 *                           runways the SID is published for, nearest one); runways shown are those
 *                           in use for departures. Dim = the SID isn't published for that runway.
 *                           SIDs the nav data doesn't have (vectors SIDs such as KMCO ATLAS) are listed
 *                           when the SUP desk or the cab has a rule for them.
 *
 * The strip bay feed picks a change up within 2 s and DEP SEQ, DEP TIMER, IDS, the radars and strips follow.
 */
var RwyConfigView = (function () {
  var PER_PAGE = 24;     // SID rows on a page (two columns of 12)

  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  /** The airport's runway end ids, once each, in order (01L, 01R, 19L...). */
  function endIds(cfg) {
    var out = [];
    var es = typeof VatflowOps !== "undefined" ? VatflowOps.ends((cfg && cfg.runways) || []) : [];
    es.forEach(function (e) { var id = VatflowDepSeq.normRwy(e.id) || e.id; if (out.indexOf(id) < 0) out.push(id); });
    return out.sort();
  }

  /**
   * What the screen shows: {icao, ends, cab (cabConfig), dep / arr ({ids, src} in use now, TWROPS),
   * hubRules (SUP desk SID rules), sids (the IDS gates, [] until the nav data is in), sidRwys (runways offered per SID)}.
   */
  function state(cfg, now) {
    var icao = cfg.icao, D = VatflowDepSeq, ops = VatflowStore.get("TWROPS_" + icao, null);
    var m = D.stored(icao, now) || VatflowStore.get("DEPSEQ_" + icao, null);
    var st = { icao: icao, ends: endIds(cfg), cab: D.cabConfig(icao), dep: (ops && ops.dep) || null, arr: (ops && ops.arr) || null,
      hubRules: D.taxiConfigFor(icao, VatflowStore.get("TAXICFG", null) || undefined).sidRules, sids: ((m && m.sids) || []).slice() };
    // SIDs with a rule but not in the nav data (no bearing: listed after the others, unpublished for no runway)
    var have = {};
    st.sids.forEach(function (g) { have[g.sid] = 1; });
    Object.keys(st.hubRules).concat(Object.keys(st.cab.sids)).sort().forEach(function (k) {
      if (!have[k]) { have[k] = 1; st.sids.push({ sid: k, dir: "", rwys: [] }); }
    });
    // the runways a SID can be sent to: those in use for departures, and any a SID is set to already
    var offer = [];
    function add(id) { if (id && offer.indexOf(id) < 0 && st.ends.indexOf(id) >= 0) offer.push(id); }
    (st.cab.dep.length ? st.cab.dep : (st.dep && st.dep.ids) || []).forEach(add);
    for (var k in st.cab.sids) add(st.cab.sids[k]);
    if (!offer.length) st.ends.forEach(add);
    st.offer = offer;
    return st;
  }

  function hhmm(ms) { var d = new Date(ms), p = function (n) { return (n < 10 ? "0" : "") + n; }; return p(d.getUTCHours()) + p(d.getUTCMinutes()) + "Z"; }

  function btn(label, act, on, extra) {
    return '<span class="rc-b' + (on ? " rc-on" : "") + (extra ? " " + extra : "") + '" data-act="' + esc(act) + '">' + esc(label) + "</span>";
  }

  function line(st, k, title) {
    var cab = st.cab[k], now = st[k], h = '<div class="rc-line"><span class="rc-lbl">' + title + "</span>" + btn("AUTO", k + ":auto", !cab.length);
    st.ends.forEach(function (id) { h += btn(id, k + ":" + id, cab.indexOf(id) >= 0); });
    h += '<span class="rc-now">' + (now && now.ids && now.ids.length ? "IN USE " + esc(now.ids.join(" ")) + (now.src ? " (" + esc(now.src) + ")" : "") : "") +
      "</span></div>";
    return h;
  }

  /** The screen's HTML (page: which page of SIDs; done: show DONE, over DEP SEQ). */
  function html(st, page, done) {
    var h = '<div class="rc-head"><span class="dq-title">RWY CONFIG</span><span class="dq-icao">' + esc(st.icao) + "</span>" +
      '<span class="rc-hint">SET FOR THIS CAB - OVERRIDES THE SUP DESK UNTIL IT CHANGES - AUTO = SUP DESK, ATIS, WIND</span>' +
      (done ? btn("DONE", "done", false, "rc-done") : "") + "</div>";
    if (!st.ends.length) return h + '<div class="dq-msg">NO RUNWAYS KNOWN FOR ' + esc(st.icao) + "</div>";
    var c = st.cab, over = c.dep.length || c.arr.length || Object.keys(c.sids).length;
    if (over && c.at) h += '<div class="rc-note rc-over">CAB OVERRIDE SET ' + hhmm(c.at) + " - STAYS UNTIL THE SUP DESK CHANGES THE RUNWAYS</div>";
    else if (c.cleared) h += '<div class="rc-note">SUP DESK CHANGED THE RUNWAYS ' + hhmm(c.cleared) + " - CAB OVERRIDE CLEARED, BACK TO AUTO</div>";
    h += line(st, "dep", "DEPARTURES") + line(st, "arr", "ARRIVALS");
    var sids = st.sids, pages = Math.max(1, Math.ceil(sids.length / PER_PAGE)), pg = Math.min(page || 0, pages - 1);
    h += '<div class="rc-sh"><span class="rc-lbl">SID RUNWAYS</span><span class="rc-hint">TAP A RUNWAY TO SEND THAT SID\'S DEPARTURES TO IT</span>' +
      (pages > 1 ? btn("PREV", "page:-1", false) + '<span class="rc-pg">' + (pg + 1) + "/" + pages + "</span>" + btn("NEXT", "page:1", false) : "") +
      btn("ALL AUTO", "sid:*:auto", false) + "</div>";
    if (!sids.length) return h + '<div class="rc-empty">THE SIDS SHOW ONCE THE NAV DATA HAS LOADED AND THE STRIP BAYS HAVE READ THE FEED</div>';
    h += '<div class="rc-sids">';
    sids.slice(pg * PER_PAGE, pg * PER_PAGE + PER_PAGE).forEach(function (g) {
      var set = st.cab.sids[g.sid] || "", hub = st.hubRules[g.sid] || "";
      h += '<div class="rc-sid"><span class="rc-sn">' + esc(g.sid) + '</span><span class="rc-dir">' + esc(g.dir || "") + "</span>" +
        btn(hub ? "SUP " + hub : "AUTO", "sid:" + g.sid + ":auto", !set, "rc-auto");
      st.offer.forEach(function (id) {
        h += btn(id, "sid:" + g.sid + ":" + id, set === id, VatflowDepSeq.sidTakes(g.rwys, id) ? "" : "rc-unpub");
      });
      h += "</div>";
    });
    return h + "</div>";
  }

  /** A tap's action on the cab config (returns the new config, or null when nothing changes). */
  function apply(cab, act, st) {
    var p = String(act || "").split(":"), c = { dep: cab.dep.slice(), arr: cab.arr.slice(), sids: {} };
    for (var k in cab.sids) c.sids[k] = cab.sids[k];
    if (p[0] === "dep" || p[0] === "arr") {
      var list = c[p[0]];
      if (p[1] === "auto") { if (!list.length) return null; c[p[0]] = []; }
      else { var i = list.indexOf(p[1]); if (i >= 0) list.splice(i, 1); else list.push(p[1]); }
      return c;
    }
    if (p[0] === "sid") {
      if (p[1] === "*") { if (!Object.keys(c.sids).length) return null; c.sids = {}; return c; }
      if (p[2] === "auto" || c.sids[p[1]] === p[2]) delete c.sids[p[1]];
      else c.sids[p[1]] = p[2];
      return c;
    }
    return null;
  }

  function RwyConfigView(el, cfg, onDone) {
    this.el = el;
    this.cfg = cfg;
    this.page = 0;
    this.last = "";
    this.onDone = onDone || null;
    el.innerHTML = '<div class="rc-root"></div>';
    this.root = el.querySelector(".rc-root");
    var self = this;
    this.root.addEventListener("mouseup", function (ev) {
      var t = ev.target;
      while (t && t !== self.root && !(t.getAttribute && t.getAttribute("data-act"))) t = t.parentNode;
      var act = t && t.getAttribute ? t.getAttribute("data-act") : null;
      if (act) self.tap(act);
    });
  }

  RwyConfigView.prototype.tap = function (act) {
    if (act === "done") { if (this.onDone) this.onDone(); return; }
    if (act.indexOf("page:") === 0) { this.page = Math.max(0, this.page + parseInt(act.slice(5), 10)); this.render(true); return; }
    var st = state(this.cfg, Date.now()), c = apply(st.cab, act, st);
    if (c) VatflowDepSeq.saveCabConfig(this.cfg.icao, c);
    this.render(true);
  };

  RwyConfigView.prototype.render = function (force) {
    var st = state(this.cfg, Date.now()), pages = Math.max(1, Math.ceil(st.sids.length / PER_PAGE));
    if (this.page >= pages) this.page = pages - 1;
    var h = html(st, this.page, !!this.onDone);
    if (force || h !== this.last) { this.root.innerHTML = h; this.last = h; }
  };

  RwyConfigView.state = state;
  RwyConfigView.html = html;
  RwyConfigView.apply = apply;
  return RwyConfigView;
})();
// In the sim these views run inside the screen host (Screen/Screen.js).
