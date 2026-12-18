/*
 * VATFLOW NTML: the shared log and RSTN Electronic Coordination (NTML Reference Guide R11, sections 6.2.5, 6.3.2).
 *
 * ONE FILE, TWO COPIES: vatflow/shared/ntml-engine.js (the NTML page, TPCTRN training mode) and
 * vatflow-hub/ntml-engine.js (TPCOPS, the shared log on the hub). Keep them identical.
 *
 * The engine keeps the entries and applies operations; it renders no text (shared/ntml-core.js does). Every
 * operation names the facility doing it (ctx.fac, "DCC" for the ATCSCC) and is checked against the
 * coordination rules here, so the hub and the training mode behave the same.
 *
 * Entry (all kinds):
 *   { id, kind, fac, pos, oi, name, at (entry time ms), sub (submitted ms), act ("initiate"|"modify"|"cancel"|"edit"),
 *     orig (id of the entry it modifies or cancels), f: {panel fields}, startAt, endAt, ufa,
 *     send: {esis, pos, fac}, coord (Coordination Complete), entryNo, local, message, emergency,
 *     logged: {FAC: ms}, removed: {FAC: ms}, deleted: {FAC: ms}, links: [ids] }
 * RSTN adds:
 *   { req, prov: [FAC], appr (needs DCC approval), st: "coord"|"apvd"|"dis"|"wd"|"direct",
 *     ps: {FAC: "?"|"Y"|"C"}, conf, ov: [FAC], aprv: {at, fac, pos, oi}, supBy (superseded by a modification),
 *     cxl (cancelled: ms), stopBy }
 *
 * Operations (op.type):
 *   "submit" {entry}                      new entry (also modify / cancel / passback / STOP via act + orig)
 *   "accept" {id}  "conf" {id}            provider (or requester for conf) during coordination
 *   "force" {id}                          requester: force accept a restriction that needs no approval
 *   "approve" {id}  "disapprove" {id}     DCC
 *   "log" {ids, at}  "remove" {ids}       move out of this facility's Pending
 *   "delete" {ids}                        take out of this facility's Log (not out of the database)
 *   "edit" {id, entry}                    non-lifecycle edit in place (RWY "(E)")
 *   "link" {ids}                          link entries together
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NtmlEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var KINDS = ["MISC", "RSTN", "DELAY", "RWY", "SUM", "EQ", "ICE", "SWAP", "COUNT", "PIREP", "MA", "TELCON", "SUA", "SISO"];
  var RTYPES = ["MIT", "MINIT", "STOP", "DSP", "APREQ", "TBM", "TXT"];
  var KEEP_MS = 48 * 3600 * 1000;       // entries kept on the server (today and yesterday's carry-over)
  var MAX_ENTRIES = 3000;
  var FAC_RE = /^[A-Z0-9]{2,5}$/;

  function str(v, n) { return String(v == null ? "" : v).slice(0, n); }
  function up(v, n) { return str(v, n).toUpperCase().trim(); }
  function num(v) { return Number.isFinite(+v) ? +v : 0; }
  function facList(v) {
    var a = Array.isArray(v) ? v : String(v || "").split(/[\/,\s]+/);
    var out = [];
    for (var i = 0; i < a.length && out.length < 20; i++) {
      var f = up(a[i], 5);
      if (FAC_RE.test(f) && out.indexOf(f) < 0) out.push(f);
    }
    return out;
  }

  /** ARTCCs (ZXX) and N90 count as centers for the approval rules (6.3.2.4; N90 since NTML 5.01). */
  function isCenter(f) { return /^Z[A-Z]{2}$/.test(f) || f === "N90"; }

  /**
   * Does this restriction need ATCSCC approval? (Section 6.3.2.4.) `by` is the submitting facility.
   * DCC's own restrictions are approved automatically and are not coordinated (6.3.2.7, 6.3.2.12).
   */
  function needsApproval(r, by) {
    if (by === "DCC") return false;
    var t = r.f.type, prov = r.prov, req = r.req;
    var selfOnly = prov.length === 1 && prov[0] === req;
    if (t === "STOP" || t === "TBM") {
      if (selfOnly) return false;
      if (prov.length === 1 && prov[0] === by && req !== by) return false;   // provider restricts itself for a requester
      return true;                                                           // any facility pair
    }
    var c2c = isCenter(req) && prov.length > 0 && prov.every(isCenter);
    if (!c2c) return false;
    if (t === "TXT") return true;
    if (t === "MIT" || t === "MINIT") {
      var v = r.f.value === "" || r.f.value == null ? null : num(r.f.value);
      var q = r.f.qual && r.f.qual !== "NONE";
      var sa = !!(r.f.alt || r.f.spd);
      if ((v === null || v === 0) && q) return false;
      if (v !== null && v > 10) return true;
      return sa;
    }
    return false;   // DSP, APREQ
  }

  /** NTML skips coordination for STOP and TBM where the requester is the provider (6.3.2.2). */
  function bypasses(r) {
    return (r.f.type === "STOP" || r.f.type === "TBM") && r.prov.length === 1 && r.prov[0] === r.req;
  }

  function cleanFields(f) {
    var out = {};
    if (!f || typeof f !== "object") return out;
    var n = 0;
    for (var k in f) {
      if (!Object.prototype.hasOwnProperty.call(f, k) || ++n > 80) continue;
      var v = f[k];
      if (typeof v === "number" || typeof v === "boolean") out[k] = v;
      else if (Array.isArray(v)) out[k] = v.slice(0, 40).map(function (x) {
        return typeof x === "object" && x ? JSON.parse(JSON.stringify(x).slice(0, 2000)) : str(x, 400);
      });
      else if (v && typeof v === "object") out[k] = JSON.parse(JSON.stringify(v).slice(0, 6000) || "{}");
      else out[k] = str(v, 4000);
    }
    return out;
  }

  function cleanSend(s) {
    s = s || {};
    var lst = function (v) { return (Array.isArray(v) ? v : []).slice(0, 40).map(function (x) { return up(x, 12); }).filter(Boolean); };
    return { esis: lst(s.esis), pos: lst(s.pos), fac: lst(s.fac) };
  }

  function createNtmlEngine(opts) {
    opts = opts || {};
    var entries = Array.isArray(opts.entries) ? opts.entries.slice() : [];
    var seq = num(opts.seq) || entries.length;
    var idPrefix = opts.idPrefix || "n";

    function byId(id) { for (var i = 0; i < entries.length; i++) if (entries[i].id === id) return entries[i]; return null; }
    function newId(now) { seq++; return idPrefix + now.toString(36) + "_" + seq.toString(36); }

    function prune(now) {
      entries = entries.filter(function (e) {
        var end = e.ufa ? Infinity : (e.endAt || e.at || 0);
        return now - Math.max(e.sub || 0, end === Infinity ? now : end) < KEEP_MS;
      });
      if (entries.length > MAX_ENTRIES) entries = entries.slice(entries.length - MAX_ENTRIES);
    }

    function allAccepted(r) { return r.prov.every(function (p) { return r.ps[p] === "Y"; }); }

    function complete(r, ctx, st, ov) {
      r.st = st;
      r.aprv = { at: ctx.now, fac: ctx.fac, pos: str(ctx.pos, 6), oi: str(ctx.oi, 4) };
      if (ov && ov.length) r.ov = ov;
      r.conf = false;
      if (st === "apvd") finishAction(r, ctx.now);
    }

    /** A modification or cancellation that completed takes effect on the original. */
    function finishAction(r, now) {
      var o = r.orig ? byId(r.orig) : null;
      if (!o) return;
      if (r.act === "cancel") { o.cxl = now; o.cxlBy = r.id; }
      else if (r.act === "modify") { o.supBy = r.id; if (r.f.type === "STOP" && o.f.type !== "STOP") o.stopBy = r.id; }
    }

    function role(r, fac) {
      if (fac === "DCC") return "dcc";
      if (fac === r.req) return "req";
      if (r.prov.indexOf(fac) >= 0) return "prov";
      return "";
    }

    function submit(op, ctx) {
      var e = op.entry;
      if (!e || typeof e !== "object" || KINDS.indexOf(e.kind) < 0) return { ok: false, error: "bad_entry" };
      var now = ctx.now;
      var x = {
        id: newId(now), kind: e.kind, fac: ctx.fac, pos: str(ctx.pos, 6), oi: str(ctx.oi, 4), name: str(ctx.name, 40),
        at: num(e.at) || now, sub: now, act: ["initiate", "modify", "cancel"].indexOf(e.act) >= 0 ? e.act : "initiate",
        f: cleanFields(e.f), send: cleanSend(e.send), coord: !!e.coord, entryNo: str(e.entryNo, 8),
        startAt: num(e.startAt) || null, endAt: num(e.endAt) || null, ufa: !!e.ufa,
        logged: {}, removed: {}, deleted: {}, links: [],
      };
      if (e.orig) {
        var o = byId(String(e.orig));
        if (!o) return { ok: false, error: "orig_not_found" };
        x.orig = o.id;
      }
      if (e.kind === "MISC") {
        x.local = !!e.local; x.message = !!e.message;
        x.emergency = !!e.emergency && ctx.fac === "DCC";
        if (x.local && x.send.fac.length) return { ok: false, error: "local_only_fac" };
      }
      if (e.kind === "RSTN") {
        x.req = up(e.req, 5) || ctx.fac;
        x.prov = facList(e.prov);
        if (!x.prov.length) {
          if (x.f.type === "STOP" || x.f.type === "TBM") x.prov = [x.req];
          else return { ok: false, error: "providing_required" };
        }
        if (RTYPES.indexOf(x.f.type) < 0) return { ok: false, error: "bad_type" };
        if (!x.startAt || !x.endAt) return { ok: false, error: "times_required" };
        if (x.act !== "cancel" && x.endAt <= now && !e.allowPast) return { ok: false, error: "expired" };
        // Overlap: duplicate values are fine unless the times overlap a current restriction (6.3.2.2 tip).
        var dup = entries.filter(function (o2) {
          return o2.kind === "RSTN" && o2.id !== x.orig && ["coord", "apvd", "direct"].indexOf(o2.st) >= 0 && !o2.supBy && !o2.cxl &&
            o2.act === x.act && o2.req === x.req && o2.prov.join("/") === x.prov.join("/") &&
            JSON.stringify(o2.f) === JSON.stringify(x.f) && o2.startAt < x.endAt && x.startAt < o2.endAt;
        });
        if (dup.length && x.act === "initiate") return { ok: false, error: "duplicate_overlap" };
        // The requester changes a restriction that is still being coordinated: withdraw it (6.3.2.9).
        var orig = x.orig ? byId(x.orig) : null;
        if (orig && orig.kind === "RSTN" && orig.st === "coord") {
          if (ctx.fac !== orig.req && ctx.fac !== "DCC") return { ok: false, error: "not_requester" };
          if (ctx.fac === "DCC") {
            // DCC opens a proposal and approves or disapproves it with changes (6.2.5.3 Open).
            orig.st = "wd"; orig.wdAt = now; orig.wdBy = x.id;
            x.orig = orig.orig || null;
            x.act = orig.act;
            x.req = orig.req;
            x.appr = true;
            x.ps = {}; orig.prov.forEach(function (p) { x.ps[p] = orig.ps[p] || "?"; });
            x.st = "coord";
            x.dccOf = orig.id;
            entries.push(x);
            complete(x, ctx, op.decision === "disapprove" ? "dis" : "apvd",
              x.prov.filter(function (p) { return x.ps[p] !== "Y"; }));
            return { ok: true, id: x.id };
          }
          orig.st = "wd"; orig.wdAt = now; orig.wdBy = x.id;
          x.orig = orig.orig || null;
          if (x.act === "modify" && !x.orig) x.act = "initiate";
          x.replaces = orig.id;
        } else if (orig && orig.kind === "RSTN" && x.act !== "initiate") {
          var rl = role(orig, ctx.fac);
          // Only the requester modifies or cancels, unless the restriction is internal or provider requested (6.3.2.8).
          if (rl !== "req" && rl !== "dcc" && !(orig.req === orig.prov[0] && orig.prov.length === 1) && orig.fac !== ctx.fac)
            return { ok: false, error: "not_requester" };
          if (orig.supBy || orig.cxl) return { ok: false, error: "already_changed" };
          if (orig.endAt <= now && x.act === "modify") return { ok: false, error: "expired" };
          if (rl === "dcc" && orig.appr === false && orig.fac !== "DCC") return { ok: false, error: "dcc_no_approval" };
        }
        if (e.passbackOf) {
          var pb = byId(String(e.passbackOf));
          if (!pb || pb.kind !== "RSTN" || pb.prov.indexOf(ctx.fac) < 0 || pb.st !== "apvd" || pb.act === "modify")
            return { ok: false, error: "no_passback" };
          if (ctx.fac === "DCC") return { ok: false, error: "no_passback" };
          x.passbackOf = pb.id;
          x.req = ctx.fac;
        }
        x.appr = needsApproval(x, ctx.fac);
        x.ps = {};
        if (ctx.fac === "DCC") {
          x.st = "apvd"; x.aprv = { at: now, fac: "DCC", pos: str(ctx.pos, 6), oi: str(ctx.oi, 4) }; x.byDcc = true;
          x.logged.DCC = now;
          finishAction(x, now);
        } else if (bypasses(x)) {
          x.st = "direct"; x.logged[ctx.fac] = now;   // straight into the submitter's Log
          finishAction(x, now);
        } else {
          x.st = "coord";
          x.prov.forEach(function (p) { x.ps[p] = p === ctx.fac ? "Y" : "?"; });   // a provider submitting on itself has accepted
          if (allAccepted(x) && !x.appr) complete(x, ctx, "apvd");
        }
        entries.push(x);
        return { ok: true, id: x.id, appr: x.appr, st: x.st };
      }
      // Everything else: straight into the submitter's Log (a MISC "Message" is not logged at the sender, 6.3.1.2).
      if (x.kind === "MISC" && x.message) { /* not logged */ }
      else x.logged[ctx.fac] = now;
      if (x.orig) {
        var o3 = byId(x.orig);
        if (o3 && o3.kind === x.kind && o3.fac !== ctx.fac && !ctx.admin) return { ok: false, error: "not_yours" };
        if (o3 && x.act === "cancel") { o3.cxl = now; o3.cxlBy = x.id; }
        else if (o3 && x.act === "modify") o3.supBy = x.id;
      }
      entries.push(x);
      return { ok: true, id: x.id };
    }

    function act(op, ctx) {
      var r = byId(String(op.id || ""));
      if (!r || r.kind !== "RSTN") return { ok: false, error: "not_found" };
      var rl = role(r, ctx.fac), now = ctx.now;
      if (op.type === "accept") {
        if (rl !== "prov" || ctx.fac === "DCC") return { ok: false, error: "not_provider" };
        if (r.st !== "coord") return { ok: false, error: "not_coordinating" };
        if (r.ps[ctx.fac] === "Y") return { ok: false, error: "already_accepted" };
        r.ps[ctx.fac] = "Y";
        if (r.conf && !r.prov.some(function (p) { return r.ps[p] === "C"; }) && !r.reqConf) r.conf = false;
        if (allAccepted(r)) {
          if (!r.appr) complete(r, ctx, "apvd");
          if (!r.prov.some(function (p) { return r.ps[p] === "C"; })) { r.conf = false; r.reqConf = false; }
        }
        return { ok: true, id: r.id };
      }
      if (op.type === "conf") {
        if (rl !== "prov" && rl !== "req") return { ok: false, error: "not_involved" };
        if (r.st !== "coord") return { ok: false, error: "not_coordinating" };
        if (rl === "prov") {
          if (r.ps[ctx.fac] === "Y") return { ok: false, error: "already_accepted" };   // collective: ignored once accepted
          r.ps[ctx.fac] = "C";
        } else r.reqConf = true;
        r.conf = true;
        return { ok: true, id: r.id };
      }
      if (op.type === "force") {
        if (rl !== "req") return { ok: false, error: "not_requester" };
        if (r.st !== "coord") return { ok: false, error: "not_coordinating" };
        if (r.appr) return { ok: false, error: "needs_approval" };
        complete(r, ctx, "apvd", r.prov.filter(function (p) { return r.ps[p] !== "Y"; }));
        r.forced = true;
        return { ok: true, id: r.id };
      }
      if (op.type === "approve" || op.type === "disapprove") {
        if (ctx.fac !== "DCC") return { ok: false, error: "dcc_only" };
        if (r.st !== "coord") return { ok: false, error: "not_coordinating" };
        if (!r.appr) return { ok: false, error: "no_approval_needed" };
        if (op.type === "approve" && r.endAt <= now && r.act !== "cancel") return { ok: false, error: "expired" };
        var ov = r.prov.filter(function (p) { return r.ps[p] !== "Y"; });
        complete(r, ctx, op.type === "approve" ? "apvd" : "dis", op.type === "approve" ? ov : null);
        return { ok: true, id: r.id };
      }
      return { ok: false, error: "unknown_op" };
    }

    /** Coordination still open for this facility? Such entries can't be logged or removed (6.3.2.3, 6.2.5.3). */
    function locked(e, fac) {
      if (e.kind !== "RSTN" || e.st !== "coord") return false;
      if (fac === "DCC" && !e.appr) return false;   // DCC may remove (not log) a no-approval restriction in coordination
      return true;
    }

    function logOrRemove(op, ctx) {
      var ids = Array.isArray(op.ids) ? op.ids.slice(0, 500) : [];
      var done = [], refused = [];
      ids.forEach(function (id) {
        var e = byId(String(id));
        if (!e) return;
        if (op.type === "log" && e.kind === "RSTN" && e.st === "coord") { refused.push(e.id); return; }
        if (op.type === "remove" && locked(e, ctx.fac) && !(e.endAt && e.endAt <= ctx.now)) { refused.push(e.id); return; }
        var map = op.type === "log" ? e.logged : e.removed;
        map[ctx.fac] = op.type === "log" && num(op.at) ? num(op.at) : ctx.now;
        done.push(e.id);
      });
      return { ok: true, done: done, refused: refused };
    }

    function apply(op, ctx) {
      ctx = ctx || {};
      ctx.now = ctx.now || Date.now();
      ctx.fac = up(ctx.fac, 5);
      if (!FAC_RE.test(ctx.fac)) return { ok: false, error: "no_facility" };
      prune(ctx.now);
      switch (op && op.type) {
        case "submit": return submit(op, ctx);
        case "accept": case "conf": case "force": case "approve": case "disapprove": return act(op, ctx);
        case "log": case "remove": return logOrRemove(op, ctx);
        case "delete": {
          (Array.isArray(op.ids) ? op.ids : []).slice(0, 500).forEach(function (id) {
            var e = byId(String(id)); if (e) e.deleted[ctx.fac] = ctx.now;
          });
          return { ok: true };
        }
        case "edit": {
          var e = byId(String(op.id || ""));
          if (!e) return { ok: false, error: "not_found" };
          if (e.fac !== ctx.fac && !ctx.admin) return { ok: false, error: "not_yours" };
          if (e.kind === "RSTN" || e.kind === "ICE") return { ok: false, error: "not_editable" };
          var n = op.entry || {};
          e.f = cleanFields(n.f);
          if (n.at) e.at = num(n.at);
          if ("startAt" in n) e.startAt = num(n.startAt) || null;
          if ("endAt" in n) e.endAt = num(n.endAt) || null;
          if ("ufa" in n) e.ufa = !!n.ufa;
          e.edited = ctx.now;
          return { ok: true, id: e.id };
        }
        case "link": {
          var ids = (Array.isArray(op.ids) ? op.ids : []).map(String).filter(function (id) { return byId(id); });
          if (ids.length < 2) return { ok: false, error: "need_two" };
          ids.forEach(function (id) {
            var e2 = byId(id);
            ids.forEach(function (o) { if (o !== id && e2.links.indexOf(o) < 0) e2.links.push(o); });
          });
          return { ok: true };
        }
        default: return { ok: false, error: "unknown_op" };
      }
    }

    return {
      apply: apply,
      entries: function () { return entries; },
      get: byId,
      seq: function () { return seq; },
      snapshot: function () { return { entries: entries, seq: seq }; },
      prune: function (now) { var n = entries.length; prune(now || Date.now()); return entries.length !== n; },
    };
  }

  /** TRACONs and other non-center facilities -> their ARTCC (for GI routing and access scope). */
  var FAC_ARTCC = {
    N90: "ZNY", PHL: "ZNY", A90: "ZBW", Y90: "ZBW", PCT: "ZDC", A80: "ZTL", C90: "ZAU", D10: "ZFW", I90: "ZHU",
    D01: "ZDV", SCT: "ZLA", L30: "ZLA", NCT: "ZOA", S46: "ZSE", P50: "ZAB", P80: "ZSE", M98: "ZMP", D21: "ZOB",
    T75: "ZKC", R90: "ZMP", F11: "ZJX", MIA: "ZMA", TPA: "ZJX", CLT: "ZTL", MEM: "ZME", BNA: "ZME", STL: "ZKC",
    MCI: "ZKC", CVG: "ZID", IND: "ZID", PIT: "ZOB", CLE: "ZOB", SDF: "ZID", JAX: "ZJX", RDU: "ZDC", BWI: "ZDC",
    DCA: "ZDC", IAD: "ZDC", ATL: "ZTL", ORD: "ZAU", MDW: "ZAU", DFW: "ZFW", IAH: "ZHU", HOU: "ZHU", DEN: "ZDV",
    LAX: "ZLA", LAS: "ZLA", SAN: "ZLA", SFO: "ZOA", OAK: "ZOA", SJC: "ZOA", SEA: "ZSE", PDX: "ZSE", PHX: "ZAB",
    MSP: "ZMP", DTW: "ZOB", BOS: "ZBW", JFK: "ZNY", LGA: "ZNY", EWR: "ZNY", TEB: "ZNY", MCO: "ZJX", FLL: "ZMA",
    SLC: "ZLC", MSY: "ZHU", AUS: "ZHU", SAT: "ZHU", ABQ: "ZAB", ANC: "ZAN", HNL: "ZHN", SJU: "ZSU",
  };
  /** The ARTCC of a facility or airport id (3- or 4-letter), or null (DCC, unknown). */
  function artccOf(f) {
    f = up(f, 5);
    if (/^Z[A-Z]{2}$/.test(f)) return f;
    if (f.length === 4 && f[0] === "K") f = f.slice(1);
    return FAC_ARTCC[f] || null;
  }
  /** ARTCCs a restriction concerns: requesting, providing and its airports' centers. */
  function artccsOf(e) {
    var out = [];
    var add = function (f) { var a = artccOf(f); if (a && out.indexOf(a) < 0) out.push(a); };
    add(e.req); (e.prov || []).forEach(add);
    String((e.f && e.f.apt) || "").split(/[\/,\s]+/).forEach(add);
    return out;
  }

  /** Is a lifecycle entry current at `now`? (Log "Showing Current Only", 6.2.1.1.) */
  function isCurrent(e, now, miscMs) {
    if (e.kind === "RSTN") {
      if (e.st === "wd" || e.st === "dis" || e.supBy || e.cxl) return false;
      if (e.act === "cancel") return false;
      return e.endAt > now;
    }
    if (e.supBy || e.cxl || e.act === "cancel") return false;
    if (e.ufa) return true;
    if (e.endAt) return e.endAt > now;
    if (["RWY", "SUM", "COUNT", "PIREP", "TELCON"].indexOf(e.kind) >= 0) return true;   // no lifecycle
    return (e.at || 0) + (miscMs || 4 * 3600e3) > now;
  }

  /** Is a restriction in effect (approved and between its times)? */
  function inEffect(e, now) {
    return e.kind === "RSTN" && (e.st === "apvd" || e.st === "direct") && e.act !== "cancel" &&
      !e.supBy && !e.cxl && e.startAt <= now && e.endAt > now;
  }

  return {
    KINDS: KINDS, RTYPES: RTYPES,
    createNtmlEngine: createNtmlEngine, needsApproval: needsApproval, bypasses: bypasses,
    isCenter: isCenter, isCurrent: isCurrent, artccOf: artccOf, artccsOf: artccsOf, FAC_ARTCC: FAC_ARTCC, inEffect: inEffect, facList: facList,
  };
});
