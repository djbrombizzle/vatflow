// Virtual D-Side: the text of an NTML restriction (hub GET /hub/ntml, vatflow-hub ntml-discord.js) as data.
// Only the plain forms are understood. Anything else comes back as kind "raw" and is shown as written, never guessed.
// Pure. Tests: node scripts/test-dside.mjs

const POINT = /^[A-Z]{3,5}\d?$/;
const SECTOR = /^(Z[A-Z]{2}) ?(\d{1,2}) ?(?:COMBINED|COMB)?$/;   // ZJX78COMBINED: whoever works ZJX sector 78
const TOKEN = /^(?:[A-Z]{2,5}\d?|[A-Z]{1,2}\d{1,4})$/;           // a fix, navaid, STAR or airway in a route

/**
 * "ORD VIA IIU 30 MIT EXCL:PROPS"                       -> mit, dests [ORD], points [IIU], nm 30, jets false, noProps true
 * "ORD via TRTLL / BENKY STAR 20 MIT PER ROUTE (...)"   -> mit, points [TRTLL, BENKY], asOne false, note "(...)"
 * "All ZAU ORD LTFC CFR" / "All IND, DSM ORD LTFC CFR"  -> cfr, from {artccs, airports}, dests [ORD]
 * "MCO via ZJX78COMBINED/ZJX17COMBINED 25 MIT AS ONE"   -> mit, points [], sectors [{artcc: ZJX, sector: 78}, ...]
 * "CLT DEPS TO MCO via SNFLD 20 MIT", "JAX DEPS TO MCO CFR" -> the same with from {airports: [CLT]}
 * "MCO via MJKAL JAFAR3 STOP RRTE ZJAYX GRNCH5"         -> reroute, off [[MJKAL, JAFAR3]], onto [[ZJAYX, GRNCH5]]
 *                                                          ("/" = either, words in a row = all of them)
 * Returns {kind: "mit" | "cfr" | "reroute" | "raw", dests, points, sectors, nm, asOne, acft: "jet" | "prop" | null,
 * noProps, note, from, off, onto, text}
 */
export function parseRestriction(text) {
  const src = String(text || "").replace(/\s+/g, " ").trim();
  const raw = { kind: "raw", text: src };
  let s = src.toUpperCase();
  const notes = [];
  s = s.replace(/\(([^)]*)\)/g, (m) => { notes.push(m); return " "; });

  let noProps = false, acft = null;
  s = s.replace(/\bEXCL:\s*(\S+)/g, (m, v) => {
    if (/^PROPS?$/.test(v)) noProps = true;
    else if (v !== "NONE") notes.push(m);
    return " ";
  });
  s = s.replace(/\bTYPE:\s*(\S+)/g, (m, v) => {
    if (/^JETS?$/.test(v)) acft = "jet";
    else if (/^PROPS?$/.test(v)) acft = "prop";
    else if (v !== "ALL") notes.push(m);
    return " ";
  });
  s = s.replace(/\bVOLUME:\S+/g, " ").replace(/\s+/g, " ").trim();

  const deps = s.match(/^([A-Z]{3}(?: ?[,/] ?[A-Z]{3})*) (?:DEPS?|DEPARTURES?) (?:TO )?(.+)$/);
  const depFrom = deps ? { artccs: [], airports: split(deps[1]) } : null;
  if (deps) {
    s = deps[2];
    const c = s.match(/^([A-Z]{3}(?: ?[,/] ?[A-Z]{3})*) (?:LTFC )?(?:CFR|APREQ)$/);
    if (c) return { kind: "cfr", dests: split(c[1]), from: depFrom, noProps, acft, note: notes.join(" "), text: src };
  }
  const stop = s.match(/^([A-Z]{3}(?: ?[,/] ?[A-Z]{3})*) (?:LTFC )?VIA (.+?) STOP,? (?:RRTE|REROUTE|RERTE)(?: VIA| TO)? (.+)$/);
  if (stop) {
    const alts = (t) => t.split("/").map((x) => x.trim().split(/ +/).filter((w) => w && w !== "STAR"));
    const off = alts(stop[2]), onto = alts(stop[3]);
    if (![...off, ...onto].every((a) => a.length && a.every((w) => TOKEN.test(w)))) return raw;
    return { kind: "reroute", dests: split(stop[1]), off, onto, from: depFrom, noProps, acft, note: notes.join(" "), text: src };
  }

  const cfr = s.match(/^ALL (.+?) ([A-Z]{3}(?: ?[,/] ?[A-Z]{3})*) (?:LTFC )?(?:CFR|APREQ)$/);
  if (cfr) {
    const from = { artccs: [], airports: [] };
    for (const t of cfr[1].split(/[\s,/]+/).filter(Boolean)) {
      if (/^Z[A-Z]{2}$/.test(t)) from.artccs.push(t);
      else if (/^[A-Z]{3}$/.test(t)) from.airports.push(t);
      else return raw;
    }
    if (!from.artccs.length && !from.airports.length) return raw;
    return { kind: "cfr", dests: split(cfr[2]), from, noProps, acft, note: notes.join(" "), text: src };
  }

  const mit = s.match(/^([A-Z]{3}(?: ?[,/] ?[A-Z]{3})*) (?:LTFC )?VIA (.+?) (\d{1,3}) ?MIT\b(.*)$/);
  if (!mit) return raw;
  const points = mit[2].replace(/\bSTARS?\b/g, " ").replace(/\bAND\b/g, "/").split(/[,/]/).map((x) => x.trim()).filter(Boolean);   // "WEST GATE" isn't two fixes
  const sectors = points.map((p) => p.match(SECTOR)).filter(Boolean).map((m) => ({ artcc: m[1], sector: m[2].padStart(2, "0") }));
  if (sectors.length ? sectors.length !== points.length : !points.length || !points.every((p) => POINT.test(p) && p !== "ALL")) return raw;
  let rest = mit[4], asOne = false;
  rest = rest.replace(/\bAS ONE\b/, () => { asOne = true; return " "; }).replace(/\bPER (?:ROUTE|FIX|STREAM|STAR)\b/, " ");
  rest = rest.replace(/\s+/g, " ").trim();
  if (rest) notes.push(rest);                       // a qualifier we don't apply: the alert says so
  const nm = +mit[3];
  if (!(nm >= 3)) return raw;
  return { kind: "mit", dests: split(mit[1]), points: sectors.length ? [] : points.map((p) => p.replace(/\d$/, "")), sectors, nm, asOne, acft, noProps,
    from: depFrom, note: notes.join(" "), text: src };
}

function split(s) { return String(s).split(/[\s,/]+/).filter(Boolean); }

/** "ORD" covers KORD, "YYZ" covers CYYZ. */
export function destCovers(dests, icao) {
  const a = String(icao || "").toUpperCase();
  return (dests || []).some((d) => a === d || (a.length === 4 && a.slice(1) === d));
}

/** Aircraft class check: true, false, or null when the type isn't known. cls: "jet" | "turboprop" | "piston" | null */
export function classCovered(r, cls) {
  if (!r.acft && !r.noProps) return true;
  if (!cls) return null;
  const jet = cls === "jet";
  return r.acft === "prop" ? !jet : jet;
}
