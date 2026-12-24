/*
 * VATFLOW Tower Cab - a flight strip bay ($SCREEN_STRIPS_n, 1536x896: three 512 columns) and its position sign
 * ($SCREEN_SIGN_n). Strips follow the FAA terminal departure strip:
 *
 *   | ACID      | BCN   | DEP  | SID FIX ./. DEST                         |  |  |  |
 *   | TYPE/EQ   | Pxxxx | EDCT |                                          |  |  |  |
 *   | CID   REV | ALT   | 1432 | RMK                                      |  |  |  |
 *
 * The route box shows only the SID and the first fix ("./." when the filed route goes on)
 * and the destination. Under DEP: the release time when VATFLOW issued one (EDCT = an
 * Airport TMU program's EDCT, REL = an FCA program's release; common/strips.js releases()).
 * With AUTO SEQ each section keeps itself in taxi order (common/strips.js sequence()).
 *
 * The board is three columns wide; each separator's section sits in one column (set on the
 * STRIP BAYS screen). A bay with no separators fills its columns left to right.
 * Tap a strip to pick it up (any bay), tap where it goes: another strip (it goes in front
 * of it), a separator (top of that section) or the empty part of a column (its bottom).
 * COCK offsets it as a reminder, DELETE removes it. The model is common/strips.js.
 *
 * DEP SEQ: a taxiing departure's strip shows its place in its runway's departure sequence
 * (common/dep-seq.js, the VATFLOW Taxi Sequencer) in the first box on the right, its runway
 * under it, and a bar down its left edge in its departure fix's colour (the colour is the
 * fix's bearing from the field, so two strips of one colour go the same way). Picking a strip
 * up also picks its aircraft on the radars (VatflowOps.select); an aircraft picked on a radar
 * has its strip outlined in cyan. The header shows the average taxi-out time (common/twr-ops.js).
 */
var StripBayView = (function () {
  var W = 1536, H = 896, COLS = 3, CW = W / COLS, HEAD = 36, FOOT = 60, SEP_H = 26, STRIP_H = 58, MIN_H = 38, GAP = 3;
  var C = {
    board: "#262b31", head: "#0f141a", headText: "#e8eef4", paper: "#ebe6d4", paperVfr: "#e4ecd8", ink: "#161616",
    rule: "#8f8878", sep: "#1c2733", sepText: "#f2f5f8", held: "#ffb000", hint: "#9fb3c6", send: "#1d4f7a", amended: "#b3261e",
    btn: "#1b2a3a", btnLine: "#4c6a88", btnText: "#e8f1fa", del: "#5a1a14", rail: "#a8873c", rel: "#0b3d91",
    sel: "#29d3ff", seqText: "#0b2a5a", taxiText: "#ffd27a"
  };

  function StripBayView(canvas, n) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.n = n;               // bay 0..2
    this.icao = null;
    this.cfg = null;
    this.st = null;
    this.rows = [];
    this.buttons = [];
    var self = this;
    canvas.addEventListener("mouseup", function (e) {
      var r = canvas.getBoundingClientRect();
      var x = (e.clientX - r.left) * canvas.width / (r.width || canvas.width);
      var y = (e.clientY - r.top) * canvas.height / (r.height || canvas.height);
      self.click(x, y);
    });
  }

  StripBayView.colors = C;

  StripBayView.prototype.setAirport = function (icao) { this.icao = icao; this.reload(); };

  StripBayView.prototype.reload = function () {
    if (!this.icao) return;
    this.cfg = VatflowStrips.config(this.icao);
    this.st = VatflowStrips.normalize(VatflowStrips.state(this.icao), this.cfg);
    this.bay = this.cfg.bays[this.n];
    VatflowStrips.applyPose(this.n, this.bay);
  };

  StripBayView.prototype.act = function (fn) {
    if (!this.icao) return;
    this.st = VatflowStrips.update(this.icao, fn);
    this.draw();
  };

  StripBayView.prototype.click = function (x, y) {
    var i, b, self = this;
    for (i = 0; i < this.buttons.length; i++) {
      b = this.buttons[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { this.act(b.fn); return; }
    }
    var held = this.st && this.st.held;
    for (i = 0; i < this.rows.length; i++) {
      var r = this.rows[i];
      if (y < r.y0 || y > r.y1 || x < r.x0 || x > r.x1) continue;
      if (r.type === "strip") {
        if (!held) {
          this.act(function (st) { st.held = r.id; });
          if (typeof VatflowOps !== "undefined") VatflowOps.select(r.id);       // ...and on the radars
        }
        else if (held === r.id) this.act(function (st) { st.held = null; });
        else this.act(function (st) { VatflowStrips.place(st, st.held, self.n, r.sec, r.idx); st.held = null; });
      } else if (held) {
        var idx = r.type === "sep" ? 0 : -1;
        this.act(function (st) { VatflowStrips.place(st, st.held, self.n, r.sec, idx); st.held = null; });
      }
      return;
    }
  };

  /**
   * Rows for the bay: separators and strips, column by column, squeezed to fit (each row
   * has x0 / x1: its column). Columns with no section get no rows.
   */
  StripBayView.prototype.layout = function () {
    var secs = this.st.bays[this.n], seps = this.bay.seps, nSeps = seps.length, total = 0, s, c;
    for (s = 0; s < secs.length; s++) total += secs[s].length;
    var cols = VatflowStrips.cols(this.bay), rows = [], hidden = 0, bottom = H - FOOT - 4;
    // what goes in each column: [{sec, from, to}] (a bay with no separators: its strips split in three)
    var parts = [[], [], []];
    if (!nSeps) {
      var per = Math.max(1, Math.ceil(secs[0].length / COLS));
      for (c = 0; c < COLS; c++) parts[c].push({ sec: 0, from: c * per, to: Math.min(secs[0].length, (c + 1) * per), sep: false });
    } else {
      for (s = 0; s < secs.length; s++) parts[cols[s]].push({ sec: s, from: 0, to: secs[s].length, sep: true });
    }
    for (c = 0; c < COLS; c++) {
      var x0 = c * CW, x1 = x0 + CW, list = parts[c];
      if (!list.length) continue;
      var n = 0, nSep = 0;
      list.forEach(function (p) { n += p.to - p.from; if (p.sep) nSep++; });
      var avail = bottom - HEAD - 4 - nSep * (SEP_H + GAP);
      var h = n ? Math.max(MIN_H, Math.min(STRIP_H, Math.floor(avail / n) - GAP)) : STRIP_H;
      var y = HEAD + 4;
      for (var k = 0; k < list.length; k++) {
        var p = list[k], sepsBelow = 0;
        for (var q = k + 1; q < list.length; q++) if (list[q].sep) sepsBelow++;
        if (p.sep) { rows.push({ type: "sep", sec: p.sec, x0: x0, x1: x1, y0: y, y1: y + SEP_H, name: seps[p.sec] }); y += SEP_H + GAP; }
        for (var i = p.from; i < p.to; i++) {
          if (y + h > bottom - sepsBelow * (SEP_H + GAP)) { hidden++; continue; }
          rows.push({ type: "strip", sec: p.sec, idx: i, id: secs[p.sec][i], x0: x0, x1: x1, y0: y, y1: y + h });
          y += h + GAP;
        }
        // the empty space under a section that has another below it in this column: its bottom
        if (k < list.length - 1) continue;
        rows.push({ type: "end", sec: p.sec, x0: x0, x1: x1, y0: y, y1: bottom });
      }
    }
    return { rows: rows, total: total, hidden: hidden };
  };

  function fit(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n) : s; }

  /** Route box text: SID + first fix ("./." when the route goes on), then the destination, in lines of n characters. */
  function routeLines(strip, n, lines) {
    var sf = VatflowStrips.sidFix(strip.route, strip.dep, strip.dest);
    var words = sf.text ? sf.text.split(" ") : [];
    if (sf.more) words.push("./.");
    words.push(strip.dest || "");
    var out = [""];
    for (var i = 0; i < words.length; i++) {
      var w = words[i], cur = out[out.length - 1];
      if ((cur ? cur.length + 1 : 0) + w.length <= n) out[out.length - 1] = cur ? cur + " " + w : w;
      else if (out.length < lines) out.push(fit(w, n));
      else { out[out.length - 1] = fit(cur, n - 4) + " ./." ; break; }
    }
    // the destination always shows at the end
    var last = out[out.length - 1], dest = strip.dest || "";
    if (dest && last.slice(-dest.length) !== dest) out[out.length - 1] = fit(last, n - dest.length - 1) + " " + dest;
    return out;
  }

  /**
   * One strip. extra (optional): {seq: {n, rwy, color} its place in the departure sequence,
   * sel: its aircraft is picked on a radar}.
   */
  StripBayView.drawStrip = function (ctx, s, x, y, w, h, held, extra) {
    extra = extra || {};
    var k = h / STRIP_H, mono = VatflowDraw.mono;
    ctx.fillStyle = s.vfr ? C.paperVfr : C.paper;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = C.rule;
    ctx.lineWidth = 1;
    var c1 = x + 128, c2 = c1 + 66, c3 = c2 + 52, box = 24, bx = x + w - box * 3;
    var cols = [c1, c2, c3, bx, bx + box, bx + box * 2];
    ctx.beginPath();
    for (var i = 0; i < cols.length; i++) { ctx.moveTo(cols[i] + 0.5, y); ctx.lineTo(cols[i] + 0.5, y + h); }
    ctx.stroke();
    var l1 = y + 17 * k, l2 = y + 34 * k, l3 = y + 51 * k;
    ctx.fillStyle = C.ink;
    ctx.textBaseline = "alphabetic";
    ctx.font = "bold " + Math.round(17 * k) + "px monospace";
    mono(ctx, fit(s.cs, 11), x + 5, l1, 10.5 * k);
    ctx.font = Math.round(14 * k) + "px monospace";
    var cw = 8.4 * k;
    mono(ctx, fit(s.type, 14), x + 5, l2, cw);
    mono(ctx, fit(s.cid, 3), x + 5, l3, cw);
    if (s.rev) {
      ctx.fillStyle = s.amended ? C.amended : C.ink;
      mono(ctx, fit(String(s.rev), 3), c1 - 4 - 3 * cw, l3, cw);
      ctx.fillStyle = C.ink;
    }
    mono(ctx, fit(s.bcn, 4), c1 + 5, l1, cw);
    mono(ctx, fit(s.ptime, 5), c1 + 5, l2, cw);
    mono(ctx, fit(s.alt, 7), c1 + 5, l3, cw);
    mono(ctx, fit(s.dep, 4), c2 + 6, l1, cw);
    if (s.rel && s.rel.t) {
      ctx.fillStyle = C.rel;
      ctx.font = "bold " + Math.round(12 * k) + "px monospace";
      mono(ctx, fit(s.rel.src, 4), c2 + 6, l2, 7.2 * k);
      ctx.font = "bold " + Math.round(14 * k) + "px monospace";
      mono(ctx, VatflowStrips.hhmm(s.rel.t), c2 + 6, l3, cw);
      ctx.fillStyle = C.ink;
      ctx.font = Math.round(14 * k) + "px monospace";
    }
    var n = Math.floor((bx - c3 - 10) / cw);
    var rl = routeLines(s, n, 2);
    mono(ctx, rl[0] || "", c3 + 5, l1, cw);
    if (rl[1]) mono(ctx, rl[1], c3 + 5, l2, cw);
    if (s.rmk) mono(ctx, fit(s.rmk.replace(/\s+/g, " "), n), c3 + 5, l3, cw);
    var q = extra.seq;
    if (q) {
      ctx.fillStyle = q.color || C.rule;                       // the departure fix's colour down the left edge
      ctx.fillRect(x, y, 5, h);
      ctx.fillStyle = C.seqText;
      ctx.font = "bold " + Math.round(20 * k) + "px monospace";
      ctx.textAlign = "center";
      ctx.fillText(String(q.n), bx + box / 2, y + 26 * k);
      ctx.font = "bold " + Math.round(11 * k) + "px monospace";
      ctx.fillText(fit(q.rwy, 3), bx + box / 2, l3);
      ctx.textAlign = "left";
    }
    if (held) {
      ctx.strokeStyle = C.held;
      ctx.lineWidth = 4;
      ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    } else if (extra.sel) {
      ctx.strokeStyle = C.sel;
      ctx.lineWidth = 4;
      ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    }
  };

  StripBayView.prototype.button = function (ctx, label, x, y, w, h, fn, fill) {
    ctx.fillStyle = fill || C.btn;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = C.btnLine;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.fillStyle = C.btnText;
    ctx.font = "bold 18px monospace";
    ctx.textAlign = "center";
    ctx.fillText(label, x + w / 2, y + h / 2 + 6);
    ctx.textAlign = "left";
    this.buttons.push({ x: x, y: y, w: w, h: h, fn: fn });
  };

  StripBayView.prototype.draw = function () {
    var ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.board;
    ctx.fillRect(0, 0, W, H);
    this.buttons = [];
    if (!this.st) {
      ctx.fillStyle = C.hint;
      ctx.font = "bold 20px monospace";
      ctx.fillText("LOCATING AIRPORT...", 20, 80);
      return;
    }
    var L = this.layout(), held = this.st.held;
    this.rows = L.rows;
    var seq = typeof VatflowDepSeq !== "undefined" ? VatflowDepSeq.stored(this.icao) : null;
    var sel = typeof VatflowOps !== "undefined" ? VatflowOps.selected() : null;
    var ops = typeof VatflowStore !== "undefined" ? VatflowStore.get("TWROPS_" + this.icao, null) : null;
    // header: bay name, strip count, zulu
    ctx.fillStyle = C.head;
    ctx.fillRect(0, 0, W, HEAD);
    ctx.fillStyle = C.headText;
    ctx.font = "bold 22px monospace";
    ctx.fillText(fit(this.bay.name, 24), 12, 26);
    var tx = ops && ops.taxi;
    if (tx && tx.avg) {                                        // average taxi-out over the last hour
      ctx.fillStyle = C.taxiText;
      ctx.font = "bold 18px monospace";
      ctx.fillText("TAXI OUT AVG " + VatflowDepSeq.mmss(tx.avg) + (tx.trend === "UP" ? " RISING" : tx.trend === "DOWN" ? " FALLING" : "") +
        " (" + tx.n + ")", 340, 25);
      ctx.fillStyle = C.headText;
    }
    ctx.font = "18px monospace";
    var z = VatflowDraw.zulu(VatflowDraw.zuluNow());
    ctx.textAlign = "right";
    ctx.fillText(L.total + " STRIP" + (L.total === 1 ? "" : "S") + "   " + z.hh + z.mm + "Z", W - 12, 25);
    ctx.textAlign = "left";
    // rails between the columns
    ctx.fillStyle = C.rail;
    for (var c = 1; c < COLS; c++) ctx.fillRect(c * CW - 2, HEAD, 4, H - HEAD - FOOT);
    for (var i = 0; i < L.rows.length; i++) {
      var r = L.rows[i], x0 = r.x0, cw = r.x1 - r.x0;
      if (r.type === "sep") {
        ctx.fillStyle = C.sep;
        ctx.fillRect(x0 + 6, r.y0, cw - 12, SEP_H);
        ctx.fillStyle = C.sepText;
        ctx.font = "bold 16px monospace";
        ctx.textAlign = "center";
        ctx.fillText(fit(r.name, 24) + (held ? "   \u25BE" : ""), x0 + cw / 2, r.y0 + 18);
        ctx.textAlign = "left";
      } else if (r.type === "strip") {
        var s = this.st.strips[r.id];
        var off = s.cocked ? 24 : 0;
        StripBayView.drawStrip(ctx, s, x0 + 6 + off, r.y0, cw - 12 - 24, r.y1 - r.y0, held === r.id,
          { seq: seq && seq.seq ? seq.seq[r.id] : null, sel: sel === r.id });
      } else if (held && r.y1 - r.y0 > 20) {
        ctx.strokeStyle = C.hint;
        ctx.setLineDash ? ctx.setLineDash([6, 6]) : null;
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 8, r.y0 + 2, cw - 16, Math.min(60, r.y1 - r.y0 - 4));
        ctx.setLineDash ? ctx.setLineDash([]) : null;
        ctx.fillStyle = C.hint;
        ctx.font = "15px monospace";
        ctx.fillText("TAP HERE: BOTTOM OF THIS COLUMN", x0 + 18, r.y0 + 26);
      }
    }
    if (L.hidden) {
      ctx.fillStyle = C.held;
      ctx.font = "bold 15px monospace";
      ctx.fillText("+" + L.hidden + " MORE NOT SHOWN", 12, H - FOOT - 8);
    }
    // footer: what to do / the held strip's buttons
    var fy = H - FOOT;
    ctx.fillStyle = C.head;
    ctx.fillRect(0, fy, W, FOOT);
    if (held && this.st.strips[held]) {
      this.button(ctx, "PUT BACK", 8, fy + 8, 200, 44, function (st) { st.held = null; });
      this.button(ctx, "COCK", 222, fy + 8, 200, 44, function (st) { VatflowStrips.cock(st, st.held); st.held = null; });
      this.button(ctx, "DELETE", 436, fy + 8, 200, 44, function (st) { VatflowStrips.remove(st, st.held, true); }, C.del);
      // send it to another bay (the end of that bay's first section), e.g. TMU -> GROUND
      var at = VatflowStrips.where(this.st, held), bx = 660, self = this;
      this.cfg.bays.forEach(function (bay, b) {
        if (at && at.bay === b) return;
        self.button(ctx, "TO " + String(bay.name || "BAY " + (b + 1)).slice(0, 12), bx, fy + 8, 230, 44, function (st) {
          VatflowStrips.place(st, st.held, b, 0, -1);
          st.held = null;
        }, C.send);
        bx += 244;
      });
      ctx.fillStyle = C.held;
      ctx.font = "bold 18px monospace";
      ctx.fillText("HOLDING " + held + ", OR TAP A SPOT", bx + 10, fy + 37);
    } else {
      ctx.fillStyle = C.hint;
      ctx.font = "16px monospace";
      ctx.fillText("TAP A STRIP TO PICK IT UP", 12, fy + 36);
    }
  };

  return StripBayView;
})();

/** Position sign under a bay: the bay's name. */
var StripSignView = (function () {
  function StripSignView(canvas, n) { this.canvas = canvas; this.ctx = canvas.getContext("2d"); this.n = n; this.name = ""; }
  StripSignView.prototype.setName = function (name) { this.name = name || ""; this.draw(); };
  StripSignView.prototype.draw = function () {
    var ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.fillStyle = "#13161a";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#e9e4d2";
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, W - 12, H - 12);
    ctx.fillStyle = "#f4f1e6";
    var size = Math.min(76, Math.floor((W - 40) / Math.max(1, this.name.length) * 1.6));
    ctx.font = "bold " + size + "px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(this.name, W / 2, H / 2 + size * 0.36);
    ctx.textAlign = "left";
  };
  return StripSignView;
})();

/**
 * MSFS gauges for bay n (1..3) and its sign. Bay 1's screen also reads the VATSIM feed and
 * prints / drops strips for all three (one reader, so strips aren't added twice), and runs
 * STRIP SYNC with other cabs (common/strip-sync.js).
 */
function vatflowRegisterStripBay(n, sign) {
  if (typeof BaseInstrument === "undefined") return;
  var tag = (sign ? "vatflow-sign-" : "vatflow-strips-") + n, templateId = (sign ? "VatflowSign" : "VatflowStrips") + n;
  class VatflowStripScreen extends BaseInstrument {
    get templateID() { return templateId; }
    get isInteractive() { return !sign; }
    connectedCallback() {
      super.connectedCallback();
      this.dim = VatflowDimmer.attach(this, "CONSOLE");
      var canvas = this.querySelector("canvas"), self = this;
      this.view = sign ? new StripSignView(canvas, n - 1) : new StripBayView(canvas, n - 1);
      this.rev = -1;
      this.flip = false;
      VatflowSite.resolve(function (site) {
        self.site = site;
        if (sign) self.view.setName(VatflowStrips.config(site.icao).bays[n - 1].name);
        else self.view.setAirport(site.icao);
        if (!sign && n === 1) {
          vatflowStripFeed(site);
          VatflowStripSync.start(site.icao);     // STRIP SYNC with other cabs (TOWER SETUP), once
        }
      });
    }
    Update() {
      super.Update();
      this.dim();
      if (!this.site) return;
      var r = VatflowStrips.rev(), now = Date.now();
      if (r !== this.rev || now - (this.last || 0) > 1000) {
        if (r !== this.rev) {
          this.rev = r;
          if (sign) this.view.setName(VatflowStrips.config(this.site.icao).bays[n - 1].name);
          else this.view.reload();
        }
        this.last = now;
        if (!sign) this.view.draw();
        this.flip = !this.flip;     // the sim repaints a canvas screen only when the page changes
        this.view.canvas.style.opacity = this.flip ? "0.999" : "1";
      }
    }
  }
  registerInstrument(tag, VatflowStripScreen);
}

/**
 * Release times for the strips: VATFLOW Airport TMU program EDCTs (the hub's state, as the
 * VATSMART / APT DASH screens get it) and FCA program releases (the programs the IDST screen
 * reads, polled every 30 s). Returns a function -> {CS: {t, src}}, or null before either has
 * come in (the strips then keep the times they have).
 */
function vatflowStripReleases() {
  if (vatflowStripReleases.get) return vatflowStripReleases.get;
  var edcts = null, fcas = null, idst = (typeof VATFLOW_TWR !== "undefined" && VATFLOW_TWR.idst) || {};
  if (typeof VatflowHub !== "undefined") VatflowHub.listen(function (h) { edcts = h.edcts || {}; });
  (function poll() {
    if (!idst.supabaseUrl || typeof XMLHttpRequest === "undefined") return;
    var x = new XMLHttpRequest();
    x.open("GET", idst.supabaseUrl + "/rest/v1/fcas?select=data", true);
    x.setRequestHeader("apikey", idst.supabaseKey);
    x.setRequestHeader("Authorization", "Bearer " + idst.supabaseKey);
    x.timeout = 15000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      if (x.status >= 200 && x.status < 300) {
        try { fcas = JSON.parse(x.responseText).map(function (r) { return r && r.data; }); } catch (e) { /* keep the last good copy */ }
      }
      setTimeout(poll, 30000);
    };
    x.send();
  })();
  vatflowStripReleases.get = function () { return edcts || fcas ? VatflowStrips.releases(edcts, fcas) : null; };
  return vatflowStripReleases.get;
}

/**
 * Reads the VATSIM feed every 20 s and prints / drops strips (one screen does this, once),
 * with their release times and, for AUTO SEQ, the airport's runways and METAR wind. The same
 * look feeds the tower's runway history and the departure sequence (vatflowTowerOps).
 */
function vatflowStripFeed(site) {
  if (vatflowStripFeed.running) return;      // the sim attached bay 1 again: the reader already runs
  vatflowStripFeed.running = true;
  var releases = vatflowStripReleases(), wind = null, runways = null;
  VatflowFeed.pollMetars([site.icao], function (m) { wind = m[site.icao] ? m[site.icao].wind : null; });
  function rwys() {
    // bundled airports carry them; others: the OpenStreetMap data another screen loaded and kept
    if (!runways || !runways.length) {
      var d = site.data || (typeof VatflowStore !== "undefined" ? VatflowStore.get("APT2_" + site.icao, null) : null);
      runways = (d && d.runways) || [];
    }
    return runways;
  }
  (function tick() {
    VatflowFeed.httpGet(VATFLOW_TWR.feedUrl, function (err, text) {
      if (!err) {
        try {
          var feed = JSON.parse(text), now = Date.now();
          var cfg = VatflowStrips.config(site.icao), st = VatflowStrips.normalize(VatflowStrips.state(site.icao), cfg);
          var info = { icao: site.icao, arp: site.arp, elevFt: site.elevFt || VATFLOW_TWR.elevFt,
            runways: rwys(), wind: wind, releases: releases() };
          if (VatflowStrips.ingest(st, cfg, feed.pilots, info, now)) {
            VatflowStrips.update(site.icao, function (fresh) {
              // apply to the newest copy (a controller may have moved strips meanwhile)
              return VatflowStrips.ingest(fresh, cfg, feed.pilots, info, now);
            });
          }
        } catch (e) { if (typeof console !== "undefined") console.error("VATFLOW strips", e); }
        try { vatflowTowerOps(site, feed, info, now); last = { feed: feed, info: info, now: now }; }
        catch (e) { if (typeof console !== "undefined") console.error("VATFLOW tower ops", e); }
      }
      setTimeout(tick, 20000);
    });
  })();
  // a runway configuration set on the RWY CONFIG screen (another screen): the runways and the
  // sequence again from the last look at once, not on the next look up to 20 s later
  var last = null, cfgAt = null;
  (function watch() {
    var c = typeof VatflowStore !== "undefined" ? VatflowStore.get("RWYCFG_" + site.icao, null) : null, at = c ? c.at || 0 : 0;
    if (cfgAt !== null && at !== cfgAt && last) {
      try { vatflowTowerOps(site, last.feed, last.info, last.now, true); }
      catch (e) { if (typeof console !== "undefined") console.error("VATFLOW tower ops", e); }
    }
    cfgAt = at;
    setTimeout(watch, 2000);
  })();
}

/**
 * After each look at the feed (bay 1's reader): notes takeoffs, landings and taxi-out times
 * (VatflowOps.record, kept as OPS_<ICAO>), works out the runways in use and the taxi-out
 * average (TWROPS_<ICAO>: {at, atis: {code, text}, wind, dep: {ids, src}, arr: {ids, src}, taxi, ctl: [{cs, freq}]};
 * src "CAB" = set by the controller on the RWY CONFIG screen, "SUP" = the vatflow.io Tower SUP desk, else ATIS / wind / traffic)
 * and the departure sequence (DEPSEQ_<ICAO>, common/dep-seq.js) for the screens.
 */
function vatflowTowerOps(site, feed, info, now, again) {
  if (typeof VatflowOps === "undefined") return;
  var icao = site.icao, O = VatflowOps, ops = VatflowStore.get("OPS_" + icao, null);
  if (!again) {          // again: the last look worked out once more (a new runway configuration), nothing recorded
    ops = O.record(ops, feed.pilots, info, now);
    VatflowStore.set("OPS_" + icao, ops);
  }
  var atis = null;
  (feed.atis || []).forEach(function (a) {
    if (a && String(a.callsign || "").toUpperCase().indexOf(icao + "_") === 0) {
      var text = (a.text_atis || []).join(" ");
      atis = atis ? { code: atis.code || a.atis_code || "", text: atis.text + " " + text } : { code: a.atis_code || "", text: text };
    }
  });
  var es = O.ends(info.runways), atisText = atis ? atis.text : "";
  var dep = O.depRunways(es, ops, atisText, info.wind, now), arr = O.arrRunways(es, ops, atisText, info.wind, now);
  var D = typeof VatflowDepSeq !== "undefined" ? VatflowDepSeq : null;
  // the runways set on the vatflow.io Tower SUP desk (the airport's shared config on the hub, also the IDST's):
  // "set by hand" = always; "follow the ATIS" = only while the ATIS names none
  var cfg = D ? D.taxiConfigFor(icao, VatflowStore.get("TAXICFG", null) || undefined, true) : null, ids = es.map(function (e) { return e.id; });
  var known = function (r) { return ids.indexOf(r) >= 0; };
  var set = cfg ? cfg.activeRunways.filter(known) : [], setA = cfg ? cfg.arrRunways.filter(known) : [], hand = cfg && cfg.rwyMode === "manual";
  if (set.length && (hand || dep.src !== "ATIS")) dep = { ids: set, src: "SUP" };
  if (setA.length && (hand || arr.src !== "ATIS")) arr = { ids: setA, src: "SUP" };
  // ...and the runways the controller set in the cab (RWY CONFIG) before both
  var cab = D && D.cabConfig ? D.cabConfig(icao) : null;
  var cabDep = cab ? cab.dep.filter(function (r) { return ids.indexOf(r) >= 0; }) : [];
  var cabArr = cab ? cab.arr.filter(function (r) { return ids.indexOf(r) >= 0; }) : [];
  if (cabDep.length) dep = { ids: cabDep, src: "CAB" };
  if (cabArr.length) arr = { ids: cabArr, src: "CAB" };
  // the field's own controllers (DEL / GND / TWR / RMP), for the IDS SPLITS box
  var lid = /^K[A-Z0-9]{3}$/.test(icao) ? icao.slice(1) : icao, ctl = [];
  (feed.controllers || []).forEach(function (c) {
    var cs = String((c && c.callsign) || "").toUpperCase(), pre = cs.split("_")[0];
    if ((pre === icao || pre === lid) && /_(DEL|GND|TWR|RMP)$/.test(cs)) ctl.push({ cs: cs, freq: c.frequency || "" });
  });
  VatflowStore.set("TWROPS_" + icao, { at: now, atis: atis, wind: info.wind, dep: dep, arr: arr, taxi: O.taxiStats(ops, now), ctl: ctl });
  if (!D || typeof VatflowTaxiSeq === "undefined" || !es.length) return;
  function seq() {
    VatflowStore.set("DEPSEQ_" + icao, D.compute(feed.pilots, { icao: icao, arp: info.arp, elevFt: info.elevFt, runways: info.runways,
      depIds: dep.ids, depSrc: dep.src, taxiCfg: D.taxiConfigFor(icao), cabCfg: D.cabConfig ? D.cabConfig(icao) : null }, ops, D.current(), now));
  }
  seq();
  // nav data / a new IDST config: the sequence again at once, not on the next look 20 s later
  var base = (VATFLOW_TWR.idst && VATFLOW_TWR.idst.siteBase) || "https://vatflow.io/";
  if (!D.current()) D.loadNav(base, function (err) { if (!err) seq(); });
  // a new copy of the shared config: the runways (Tower SUP desk) again at once if this airport's changed, else just the sequence
  var had = JSON.stringify((VatflowStore.get("TAXICFG", null) || {})[icao] || null);
  D.loadTaxiConfig(function (all) {
    if (JSON.stringify((all || {})[icao] || null) !== had) vatflowTowerOps(site, feed, info, now, true);
    else seq();
  });
}
