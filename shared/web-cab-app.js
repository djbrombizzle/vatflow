/*
 * Web Cab (cab.html): the VATFLOW Tower Cab's console screens in a browser. The screens are the cab's own code
 * (webcab/, copied by scripts/sync-web-cab.mjs): one ScreenHost per tile, each with the cab's MENU to pick its
 * app, drawn at the sim's 1024x768 and scaled to the tile. Plain script (the cab's code is globals).
 *
 *   ?apt=KATL          airport (kept in localStorage webcab_apt)
 *   ?pop=<app>&n=<id>  one screen filling the window (POP OUT on a tile)
 *
 * Display and planning only, like the cab: it sends nothing to pilots or CRC. IDST releases and strip sync go
 * where they go in the cab (the IDST database, the hub's strip room), only when the controller uses them.
 */
(function () {
  "use strict";
  var HUB = "https://vatflow-hub-production.up.railway.app";
  var cfg = VATFLOW_TWR;
  // the sim reads these from its package; here: the copies next to this page, and vNAS's map list through the hub
  // (vNAS only lets its own sites read the ARTCC file in a browser; the map drawings themselves are open)
  cfg.rampBase = "webcab/ramp/";
  cfg.facilitiesBase = HUB + "/hub/vnas-maps/";

  var W = 1024, H = 768;
  var COUNTS = [1, 2, 3, 4, 6, 9];
  var GRID = { 1: [1, 1], 2: [2, 1], 3: [3, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3] };
  // first app of each tile (a tile keeps the app picked in its MENU: VatflowStore SCREEN_WEB<n>)
  var DEFAULTS = ["asdex", "dbrite", "depseq", "idst", "ids", "vatsmart", "rampmap", "aptdemand", "rvr"];
  var KEY_COUNT = "webcab_count", KEY_INFO = "webcab_info", KEY_STRIPS = "webcab_strips";

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var icao = (params.get("apt") || "KATL").toUpperCase();
  var popApp = params.get("pop");

  // ---- scaling: each .fit box holds one .scr drawn at w x h ----
  var fits = [];
  function fitBox(box, w, h) {
    var scr = document.createElement("div");
    scr.className = "scr";
    scr.style.width = w + "px";
    scr.style.height = h + "px";
    box.appendChild(scr);
    var f = { box: box, scr: scr, w: w, h: h };
    fits.push(f);
    place(f);
    return scr;
  }
  function place(f) {
    var bw = f.box.clientWidth, bh = f.box.clientHeight;
    if (!bw || !bh) return;
    var k = Math.min(bw / f.w, bh / f.h);
    f.scr.style.transform = "translate(" + ((bw - f.w * k) / 2) + "px," + ((bh - f.h * k) / 2) + "px) scale(" + k + ")";
  }
  function placeAll() { fits = fits.filter(function (f) { return f.box.isConnected; }); fits.forEach(place); }
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(placeAll).observe(document.body);
  window.addEventListener("resize", placeAll);

  // ---- screen tiles ----
  var hosts = [];
  function screenFor(n, def) { return { id: "WEB" + n, group: "CONSOLE", faceDeg: 0, def: def, alt: "asdex" }; }

  function addTile(grid, screen, tools) {
    var box = document.createElement("div");
    box.className = "fit tile";
    grid.appendChild(box);
    var root = fitBox(box, W, H);
    var host = new ScreenHost(root, screen, cfg);
    host.start();
    host.tile = box;
    hosts.push(host);
    if (tools) {
      var t = document.createElement("div");
      t.className = "tools";
      t.innerHTML = '<button type="button" title="Open this screen in its own window">POP OUT</button>';
      t.firstChild.addEventListener("click", function () { popOut(host); });
      box.appendChild(t);
    }
    return host;
  }

  function popOut(host) {
    var app = host.appId || host.screen.def;
    var url = "cab.html?apt=" + encodeURIComponent(icao) + "&pop=" + encodeURIComponent(app) + "&n=" + encodeURIComponent(host.screen.id);
    window.open(url, "vatflow-webcab-" + host.screen.id, "popup,width=1040,height=800");
  }

  function count() {
    var n = parseInt(localStorage.getItem(KEY_COUNT), 10);
    return COUNTS.indexOf(n) >= 0 ? n : 4;
  }

  function layout(n) {
    var grid = $("grid"), g = GRID[n];
    grid.style.gridTemplateColumns = "repeat(" + g[0] + ", minmax(0, 1fr))";
    grid.style.gridTemplateRows = "repeat(" + g[1] + ", minmax(0, 1fr))";
    // keep the tiles already up (their apps keep running), add or take down the rest
    while (hosts.length > n) {
      var h = hosts.pop();
      h.shutdown();
      h.tile.remove();
    }
    for (var i = hosts.length; i < n; i++) addTile(grid, screenFor(i + 1, DEFAULTS[i] || "asdex"), true);
    var btns = $("counts").children;
    for (var j = 0; j < btns.length; j++) btns[j].classList.toggle("on", +btns[j].dataset.n === n);
    requestAnimationFrame(placeAll);
  }

  setInterval(function () { hosts.forEach(function (h) { h.update(); }); }, 100);

  // ---- INFO column: TWR INFO, clock, VSCS (the cab's HTML templates) ----
  function zuluSec() { var d = new Date(); return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(); }
  function template(gauge, id, then) {
    fetch("webcab/" + gauge).then(function (r) { return r.text(); }).then(function (text) {
      var t = new DOMParser().parseFromString(text, "text/html").getElementById(id);
      if (t) then(t.innerHTML);
    }).catch(function (e) { console.error("Web Cab template " + gauge, e); });
  }
  var infoUp = false;
  function startInfo() {
    if (infoUp) return;
    infoUp = true;
    var col = $("info");
    function slot(w, h, tag) {
      var box = document.createElement("div");
      box.className = "fit";
      box.style.aspectRatio = w + " / " + h;
      box.style.flex = "none";
      col.appendChild(box);
      var scr = fitBox(box, w, h);
      var el = document.createElement(tag);
      el.style.cssText = "display:block;width:100%;height:100%;position:relative;";
      scr.appendChild(el);
      return el;
    }
    var tiEl = slot(1024, 512, "vatflow-twrinfo"), ckEl = slot(512, 128, "vatflow-clock"), vsEl = slot(512, 384, "vatflow-vscs");
    VatflowSite.resolve(function () {
      template("TwrInfo/TwrInfo.html", "VatflowTwrInfo", function (html) {
        tiEl.innerHTML = html;
        var info = new TwrInfoView(tiEl.querySelector("#ti-root"), cfg);
        info.startMetar();
        VatflowFeed.poll(cfg, function (s) { info.setFeed(s); }, function (e) { info.setFeedError(e); });
        // no sim here: AW is the field's live ITWS wind (magnetic, runwayweather.com) where it has one, else the
        // METAR's (true, made magnetic); no windshear alarm and no sim altimeter
        var itws = null;
        VatflowOps.pollItws(cfg.icao, function (w) { itws = w; });
        setInterval(function () {
          var w = info.metar && info.metar.wind, sim = { zuluSec: zuluSec() };
          if (itws) sim.liveWind = itws;
          else if (w && /^\d{3}$/.test(w.dir)) {
            sim.liveWind = { dirMag: ((+w.dir - (cfg.magVarDeg || 0)) % 360 + 360) % 360, kt: w.kt, gust: w.gust || null, src: "METAR" };
          }
          info.render(sim);
        }, 500);
      });
      template("Clock/Clock.html", "VatflowClock", function (html) {
        ckEl.innerHTML = html;
        var clock = new ClockView(ckEl);
        setInterval(function () { clock.render(zuluSec()); }, 250);
      });
      template("Vscs/Vscs.html", "VatflowVscs", function (html) {
        vsEl.innerHTML = html;
        var vscs = new VscsView(vsEl, cfg);
        (function tick() {
          VatflowFeed.httpGet(cfg.feedUrl, function (e, t) {
            if (!e) { try { vscs.setFeed(JSON.parse(t)); } catch (x) { /* next time */ } }
            setTimeout(tick, 60000);
          });
        })();
      });
    });
  }

  // ---- STRIPS: the three bays and their signs ----
  var stripsUp = false;
  function startStrips() {
    if (stripsUp) return;
    stripsUp = true;
    VatflowSite.resolve(function (site) {
      var bays = [], signs = [], row = $("strips");
      for (var n = 0; n < 3; n++) {
        var col = document.createElement("div");
        col.className = "bay";
        row.appendChild(col);
        var signBox = document.createElement("div"), trayBox = document.createElement("div");
        signBox.className = "fit sign";
        trayBox.className = "fit tray";
        col.appendChild(signBox);
        col.appendChild(trayBox);
        var sc = document.createElement("canvas"); sc.width = 512; sc.height = 128;
        sc.style.cssText = "width:512px;height:128px;";
        fitBox(signBox, 512, 128).appendChild(sc);
        var bc = document.createElement("canvas"); bc.width = 1536; bc.height = 896;
        bc.style.cssText = "width:1536px;height:896px;";
        fitBox(trayBox, 1536, 896).appendChild(bc);
        var bay = new StripBayView(bc, n);
        bay.setAirport(site.icao);
        bays.push(bay);
        var sign = new StripSignView(sc, n);
        sign.setName(VatflowStrips.config(site.icao).bays[n].name);
        signs.push(sign);
      }
      var rev = -1;
      setInterval(function () {
        var r = VatflowStrips.rev();
        if (r !== rev) {
          rev = r;
          bays.forEach(function (b) { b.reload(); });
          signs.forEach(function (s, i) { s.setName(VatflowStrips.config(site.icao).bays[i].name); });
        }
        bays.forEach(function (b) { b.draw(); });
      }, 500);
      requestAnimationFrame(placeAll);
    });
  }

  function toggle(cls, key, start, btn, on) {
    if (on === undefined) on = !document.body.classList.contains(cls);
    document.body.classList.toggle(cls, on);
    btn.classList.toggle("on", on);
    localStorage.setItem(key, on ? "1" : "0");
    if (on) start();
    requestAnimationFrame(placeAll);
  }

  // ---- start ----
  if (popApp) {
    // one screen, the whole window: the tile's own screen id, so MENU choices made here stay with that tile
    document.body.classList.add("pop");
    var id = (params.get("n") || "POP").replace(/[^A-Z0-9_]/gi, "").slice(0, 16) || "POP";
    if (VatflowApps.APPS[popApp]) VatflowStore.set("SCREEN_" + id, popApp);
    var grid = $("grid");
    grid.style.gridTemplateColumns = "minmax(0, 1fr)";
    grid.style.gridTemplateRows = "minmax(0, 1fr)";
    grid.style.padding = "0";
    var h = addTile(grid, { id: id, group: "CONSOLE", faceDeg: 0, def: popApp, alt: "asdex" }, false);
    h.tile.style.border = "0";
    document.title = (VatflowApps.APPS[popApp] ? VatflowApps.APPS[popApp].label : "Screen") + " " + icao + " — Web Cab";
    return;
  }

  $("apt").value = icao;
  $("bar").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var v = $("apt").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{3,4}$/.test(v)) return;
    if (v.length === 3 && /^[A-Z]{3}$/.test(v)) v = "K" + v;
    localStorage.setItem("webcab_apt", v);
    params.set("apt", v);
    location.search = "?" + params;
  });
  $("viewLink").href = "cab-view.html?apt=" + encodeURIComponent(icao);
  COUNTS.forEach(function (n) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = String(n);
    b.dataset.n = n;
    b.addEventListener("click", function () { localStorage.setItem(KEY_COUNT, String(n)); layout(n); });
    $("counts").appendChild(b);
  });
  $("infoBtn").addEventListener("click", function () { toggle("info", KEY_INFO, startInfo, $("infoBtn")); });
  $("stripsBtn").addEventListener("click", function () { toggle("strips", KEY_STRIPS, startStrips, $("stripsBtn")); });
  $("helpBtn").addEventListener("click", function () { $("help").classList.toggle("show"); });
  $("resetBtn").addEventListener("click", function () {
    for (var i = 1; i <= 9; i++) VatflowStore.set("SCREEN_WEB" + i, null);
    var n = hosts.length;
    while (hosts.length) { var x = hosts.pop(); x.shutdown(); x.tile.remove(); }
    layout(n);
  });
  // the strip reader (prints / drops strips, and feeds DEP SEQ, DEP TIMER and the IDS intervals) and STRIP SYNC run
  // here whether the bays are shown or not, as strip bay 1's screen runs them in the cab. Only in this window: pop-outs
  // read the same state from localStorage, and a second reader would print strips twice.
  VatflowSite.resolve(function (site) {
    vatflowStripFeed(site);
    VatflowStripSync.start(site.icao);
  });
  layout(count());
  toggle("info", KEY_INFO, startInfo, $("infoBtn"), localStorage.getItem(KEY_INFO) !== "0");
  toggle("strips", KEY_STRIPS, startStrips, $("stripsBtn"), localStorage.getItem(KEY_STRIPS) === "1");
  VatflowSite.resolve(function (site) {
    $("aptName").textContent = (site && (site.name || site.icao)) || icao;
    document.title = icao + " — Web Cab — VATFLOW";
  });
})();
