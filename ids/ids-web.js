/*
 * IDS in a browser (ids.html): runs the VATFLOW Tower Cab's IDS page (ids/Ids.js) without the cab.
 *
 * The files next to this one are copies from github.com/djbrombizzle/msfs-tower-cabs
 * (towers/vatflow-cab/package/html_ui/Pages/VCockpit/Instruments/VatflowTower/: Ids/Ids.js,
 * Ids/Ids.css, common/twr-ops.js, common/dep-seq.js, common/vatflow-taxiseq.js,
 * common/vatflow-datis.js, common/vatflow-hub.js). Copy them again when the cab's IDS changes;
 * see ids/README.md. This file stands in for what the cab provides around them:
 *
 *   VatflowStore  the sim's storage -> memory (TAXICFG also in localStorage)
 *   VatflowFeed   XHR GET + METAR polling (metar.vatsim.net)
 *   VatflowDraw   the Zulu clock
 *   the strip bay feed (StripBay.js vatflowTowerOps): every 20 s the VATSIM feed -> OPS_<ICAO>,
 *                 TWROPS_<ICAO>, DEPSEQ_<ICAO> and a STRIPS_<ICAO> with the release times only
 *   the airport   runways from data/nav/runways.json, the field elevation from the aircraft
 *                 parked there
 */
(function () {
  var FEED_URL = "https://data.vatsim.net/v3/vatsim-data.json";
  var SB_URL = "https://qoaipsfcidpymboojfwa.supabase.co", SB_KEY = "sb_publishable_6Pj7jeRN0AQBcjl44MoCNA_zjsvFs79";
  var FEED_MS = 20000;

  // ---------------------------------------------------------------- stand-ins for the cab's globals
  var mem = {};
  window.VatflowStore = {
    get: function (k, d) {
      if (k in mem) return mem[k];
      if (k === "TAXICFG") { try { var v = JSON.parse(localStorage.getItem("vatflowIds.taxicfg") || "null"); if (v) return (mem[k] = v); } catch (e) { /* none */ } }
      return d;
    },
    set: function (k, v) {
      mem[k] = v;
      if (k === "TAXICFG") { try { localStorage.setItem("vatflowIds.taxicfg", JSON.stringify(v)); } catch (e) { /* full */ } }
    }
  };

  function pad(n, w) { var s = String(n); while (s.length < w) s = "0" + s; return s; }
  function httpGet(url, cb) {
    var x = new XMLHttpRequest();
    x.open("GET", url, true);
    x.timeout = 20000;
    x.onload = function () { if (x.status >= 200 && x.status < 300) cb(null, x.responseText); else cb(new Error("HTTP " + x.status)); };
    x.onerror = function () { cb(new Error("network error")); };
    x.ontimeout = function () { cb(new Error("timeout")); };
    x.send();
  }
  function parseMetar(text) {
    var out = { raw: String(text || "").trim(), wind: null, altim: null };
    var w = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(out.raw);
    if (w) out.wind = { dir: w[1], kt: +w[2], gust: w[3] ? +w[3] : null };
    var a = /\bA(\d{4})\b/.exec(out.raw);
    if (a) out.altim = a[1].slice(0, 2) + "." + a[1].slice(2);
    return out;
  }
  window.VatflowFeed = {
    pad: pad,
    httpGet: httpGet,
    pollMetars: function (icaos, onData) {
      (function round() {
        var got = {}, left = icaos.length;
        icaos.forEach(function (icao) {
          httpGet("https://metar.vatsim.net/metar.php?id=" + icao, function (err, text) {
            if (!err && text && text.indexOf(icao) >= 0) got[icao] = parseMetar(text.split(/\r?\n/)[0]);
            if (--left === 0) onData(got);
          });
        });
        setTimeout(round, 5 * 60000);
      })();
    }
  };
  window.VatflowDraw = {
    zuluNow: function () { var d = new Date(); return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(); },
    zulu: function (sec) { return { hh: pad(Math.floor(sec / 3600) % 24, 2), mm: pad(Math.floor(sec / 60) % 60, 2), ss: pad(Math.floor(sec) % 60, 2) }; }
  };

  // ---------------------------------------------------------------- the airport

  /** data/nav/runways.json ends ([id, lat, lon, hdg, ft], in pairs) -> the cab's runways [{ids, a, b}]. */
  function runwaysFrom(list) {
    var out = [], used = {};
    (list || []).forEach(function (e, i) {
      if (used[i]) return;
      var num = parseInt(e[0], 10), want = ((num + 18 - 1) % 36) + 1, side = { L: "R", R: "L", C: "C" }[String(e[0]).slice(-1)] || "";
      for (var j = i + 1; j < list.length; j++) {
        if (used[j]) continue;
        var o = list[j];
        if (parseInt(o[0], 10) === want && (String(o[0]).replace(/^\d+/, "") === side)) {
          used[i] = used[j] = true;
          out.push({ ids: [e[0], o[0]], a: [e[1], e[2]], b: [o[1], o[2]] });
          return;
        }
      }
    });
    return out;
  }

  /** The field elevation: the median altitude of the aircraft parked within 3 nm (kept per airport). */
  function elevFrom(pilots, arp, icao) {
    var alts = [];
    (pilots || []).forEach(function (p) {
      if (typeof p.latitude !== "number" || (p.groundspeed || 0) > 5) return;
      var dy = (p.latitude - arp.lat) * 60, dx = (p.longitude - arp.lon) * 60 * Math.cos(arp.lat * Math.PI / 180);
      if (dx * dx + dy * dy < 9) alts.push(p.altitude || 0);
    });
    var key = "vatflowIds.elev." + icao;
    if (alts.length >= 2) {
      alts.sort(function (a, b) { return a - b; });
      var m = alts[Math.floor(alts.length / 2)];
      try { localStorage.setItem(key, String(m)); } catch (e) { /* full */ }
      return m;
    }
    var kept = parseFloat(localStorage.getItem(key) || "");
    return isNaN(kept) ? null : kept;
  }

  // ---------------------------------------------------------------- release times (as the cab's strips)

  var edcts = null, fcas = null;
  function pollFcas() {
    var x = new XMLHttpRequest();
    x.open("GET", SB_URL + "/rest/v1/fcas?select=data", true);
    x.setRequestHeader("apikey", SB_KEY);
    x.setRequestHeader("Authorization", "Bearer " + SB_KEY);
    x.onload = function () {
      if (x.status >= 200 && x.status < 300) { try { fcas = JSON.parse(x.responseText).map(function (r) { return r && r.data; }); } catch (e) { /* keep */ } }
      setTimeout(pollFcas, 30000);
    };
    x.onerror = function () { setTimeout(pollFcas, 60000); };
    x.send();
  }

  /** {CS: {t, src: "EDCT" | "REL"}}, the later one when a flight has both (as VatflowStrips.releases). */
  function releases() {
    var out = {};
    function add(cs, t, src) { if (cs && +t > 0 && (!out[cs] || +t > out[cs].t)) out[cs] = { t: +t, src: src }; }
    for (var k in edcts || {}) { var e = edcts[k]; if (e) add(e.cs, e.t, "EDCT"); }
    (fcas || []).forEach(function (f) {
      if (!f || f.enabled === false || !f.releases || typeof f.releases !== "object") return;
      for (var cs in f.releases) { var r = f.releases[cs]; if (r) add(cs, r.edctMs, "REL"); }
    });
    return out;
  }

  // ---------------------------------------------------------------- the feed (as the cab's vatflowTowerOps)

  function towerOps(icao, feed, info, now, again) {
    var O = VatflowOps, D = VatflowDepSeq, ops = VatflowStore.get("OPS_" + icao, null);
    if (!again) {          // again: the same look worked out once more (a new shared config), nothing recorded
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
    // the vatflow.io Tower SUP desk's runways (the airport's shared config on the hub), as the cab's
    // strip bay feed: "set by hand" = always, "follow the ATIS" = while the ATIS names none
    var cfg = D.taxiConfigFor(icao, VatflowStore.get("TAXICFG", null) || undefined, true), ids = es.map(function (e) { return e.id; });
    var known = function (r) { return ids.indexOf(r) >= 0; };
    var set = cfg.activeRunways.filter(known), setA = cfg.arrRunways.filter(known), hand = cfg.rwyMode === "manual";
    if (set.length && (hand || dep.src !== "ATIS")) dep = { ids: set, src: "SUP" };
    if (setA.length && (hand || arr.src !== "ATIS")) arr = { ids: setA, src: "SUP" };
    var lid = /^K[A-Z0-9]{3}$/.test(icao) ? icao.slice(1) : icao, ctl = [];
    (feed.controllers || []).forEach(function (c) {
      var cs = String((c && c.callsign) || "").toUpperCase(), pre = cs.split("_")[0];
      if ((pre === icao || pre === lid) && /_(DEL|GND|TWR|RMP)$/.test(cs)) ctl.push({ cs: cs, freq: c.frequency || "" });
    });
    VatflowStore.set("TWROPS_" + icao, { at: now, atis: atis, wind: info.wind, dep: dep, arr: arr, taxi: O.taxiStats(ops, now), ctl: ctl });
    // release times on "strips": the departures from here
    var rel = releases(), strips = {};
    (feed.pilots || []).concat(feed.prefiles || []).forEach(function (p) {
      var fp = p && p.flight_plan;
      if (!fp || String(fp.departure || "").toUpperCase() !== icao || !rel[p.callsign]) return;
      strips[p.callsign] = { dest: String(fp.arrival || "").toUpperCase().replace(/^K(?=[A-Z0-9]{3}$)/, ""), rel: rel[p.callsign] };
    });
    VatflowStore.set("STRIPS_" + icao, { strips: strips });
    if (!es.length) return;
    function seq() {
      VatflowStore.set("DEPSEQ_" + icao, D.compute(feed.pilots, { icao: icao, arp: info.arp, elevFt: info.elevFt, runways: info.runways,
        depIds: dep.ids, depSrc: dep.src, taxiCfg: D.taxiConfigFor(icao) }, ops, D.current(), now));
    }
    seq();
    if (!D.current()) D.loadNav("./", function (err) { if (!err) seq(); });
    // a new copy of the shared config: the runways (Tower SUP desk) again at once if this airport's changed
    var had = JSON.stringify((VatflowStore.get("TAXICFG", null) || {})[icao] || null);
    D.loadTaxiConfig(function (all) {
      if (JSON.stringify((all || {})[icao] || null) !== had) towerOps(icao, feed, info, now, true);
      else seq();
    });
  }

  // ---------------------------------------------------------------- the page

  function icaoWanted() {
    var q = /[?&]icao=([A-Za-z0-9]{3,4})/.exec(location.search), v = q ? q[1] : localStorage.getItem("vatflowIds.icao") || "KATL";
    v = v.toUpperCase();
    return /^[A-Z0-9]{3}$/.test(v) ? "K" + v : v;
  }

  function fit() {
    var wrap = document.getElementById("idsWrap"), box = document.getElementById("idsScreen");
    var top = wrap.getBoundingClientRect().top, w = window.innerWidth - 16, h = window.innerHeight - top - 8;
    var s = Math.max(0.4, Math.min(w / 1024, h / 730));
    box.style.transform = "scale(" + s + ")";
    wrap.style.height = Math.round(730 * s) + "px";
    wrap.style.width = Math.round(1024 * s) + "px";
  }

  function status(t, bad) {
    var el = document.getElementById("idsStatus");
    el.textContent = t;
    el.className = "status" + (bad ? " err" : "");
  }

  function start() {
    var icao = icaoWanted(), input = document.getElementById("idsIcao");
    input.value = icao;
    document.getElementById("idsForm").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var v = input.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{3,4}$/.test(v)) return;
      localStorage.setItem("vatflowIds.icao", /^[A-Z0-9]{3}$/.test(v) ? "K" + v : v);
      location.search = "?icao=" + encodeURIComponent(v);
    });
    try { localStorage.setItem("vatflowIds.icao", icao); } catch (e) { /* private mode */ }
    document.title = icao + " IDS - VATFLOW";
    window.addEventListener("resize", fit);
    fit();
    status("LOADING " + icao + "...");
    httpGet("data/nav/runways.json", function (err, text) {
      var all = null;
      try { all = err ? null : JSON.parse(text); } catch (e) { all = null; }
      var ends = all && all[icao];
      if (!ends || !ends.length) { status("NO RUNWAY DATA FOR " + icao + " (US AIRPORTS ONLY)", true); }
      var runways = runwaysFrom(ends || []), lat = 0, lon = 0;
      (ends || []).forEach(function (e) { lat += e[1]; lon += e[2]; });
      var arp = ends && ends.length ? { lat: lat / ends.length, lon: lon / ends.length } : { lat: 0, lon: 0 };
      var cfg = { icao: icao, lid: /^K[A-Z0-9]{3}$/.test(icao) ? icao.slice(1) : icao, runways: runways, arp: arp };
      var view = new IdsView(document.getElementById("idsScreen"), cfg);
      view.start();
      VatflowHub.listen(function (h) { edcts = h.edcts || {}; });
      pollFcas();
      setInterval(function () { view.render(); }, 1000);
      view.render();
      var wind = null, elev = null;
      VatflowFeed.pollMetars([icao], function (m) { wind = m[icao] ? m[icao].wind : wind; });
      (function tick() {
        httpGet(FEED_URL, function (e, t) {
          if (e) status("VATSIM FEED: " + e.message, true);
          else {
            try {
              var feed = JSON.parse(t), now = Date.now();
              elev = elevFrom(feed.pilots, arp, icao);
              if (elev == null) elev = 0;
              towerOps(icao, feed, { icao: icao, arp: arp, elevFt: elev, runways: runways, wind: wind }, now);
              if (ends && ends.length) status("VATSIM " + VatflowDraw.zulu(VatflowDraw.zuluNow()).hh + VatflowDraw.zulu(VatflowDraw.zuluNow()).mm + "Z");
            } catch (x) { status("FEED ERROR: " + x.message, true); if (window.console) console.error(x); }
          }
          setTimeout(tick, FEED_MS);
        });
      })();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
