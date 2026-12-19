// Virtual D-Side: the text of an NTML restriction (hub GET /hub/ntml, vatflow-hub ntml-discord.js) as data.
// Only the plain forms are understood. Anything else comes back as kind "raw" and is shown as written, never guessed.
// Pure. Tests: node scripts/test-dside.mjs

const POINT = /^[A-Z]{3,5}\d?$/;

/**
 * "ORD VIA IIU 30 MIT EXCL:PROPS"                       -> mit, dests [ORD], points [IIU], nm 30, jets false, noProps true
 * "ORD via TRTLL / BENKY STAR 20 MIT PER ROUTE (...)"   -> mit, points [TRTLL, BENKY], asOne false, note "(...)"
 * "All ZAU ORD LTFC CFR" / "All IND, DSM ORD LTFC CFR"  -> cfr, from {artccs, airports}, dests [ORD]
 * Returns {kind: "mit" | "cfr" | "raw", dests, points, nm, asOne, acft: "jet" | "prop" | null, noProps, note, from, text}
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
  if (!points.length || !points.every((p) => POINT.test(p) && p !== "ALL")) return raw;
  let rest = mit[4], asOne = false;
  rest = rest.replace(/\bAS ONE\b/, () => { asOne = true; return " "; }).replace(/\bPER (?:ROUTE|FIX|STREAM|STAR)\b/, " ");
  rest = rest.replace(/\s+/g, " ").trim();
  if (rest) notes.push(rest);                       // a qualifier we don't apply: the alert says so
  const nm = +mit[3];
  if (!(nm >= 3)) return raw;
  return { kind: "mit", dests: split(mit[1]), points: points.map((p) => p.replace(/\d$/, "")), nm, asOne, acft, noProps,
    note: notes.join(" "), text: src };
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
