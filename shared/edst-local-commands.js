// EDST commands typed in the MCA (ERAM TI 6110.101 ch. 16). UU ... and QF change only this screen; AM (amend one
// field) and QP (point out) are passed to CRC by the page. WR / AR: weather report and altimeter stations.
// parseLocalCommand(raw) -> null (not one of these) | {act, ...} | {error}. Tests: node scripts/test-edst-uu.mjs

const SORT = { B: "boundary", T: "ctime", C: "cstatus", A: "cs", D: "dest" };

export function parseLocalCommand(raw) {
  const t = String(raw || "").trim().toUpperCase().split(/\s+/);
  if (t[0] === "QF") return t.length === 2 ? { act: "readout", flid: t[1] } : { error: t.length < 2 ? "NO FLID" : "FORMAT" };
  if (t[0] === "AM") return parseAmend(String(raw).trim().toUpperCase());
  if (t[0] === "QP") return parsePointOut(t.slice(1));
  // WR / AR <stations>: weather report / altimeter windows; a station already listed is taken off (ch. 11, 12).
  if (t[0] === "WR" || t[0] === "AR") {
    const list = t.slice(1), act = t[0] === "WR" ? "wx" : "altim";
    if (list[0] === "R") return list.length === 2 && /^[A-Z][A-Z0-9]{2,3}$/.test(list[1]) ? { act: act + "read", icao: list[1] } : { error: "FORMAT" };
    return list.every((x) => /^[A-Z][A-Z0-9]{2,3}$/.test(x)) ? { act, list } : { error: "INVALID STATION" };
  }
  if (t[0] !== "UU") return null;
  const [, a, b] = t;
  if (t.length > 3) return { error: "FORMAT" };
  if (!a) return { act: "acl" };
  if (b != null) {
    if (a === "A") return { act: "show", flid: b };
    if (a === "W" && /^\d{3}$/.test(b)) return { act: "wind" };
    return { error: "FORMAT" };
  }
  const one = { A: "acl", D: "dep", G: "gpd", W: "wind", X: "menus", R: "reset", C: "cleanup", P: "posting" }[a];
  if (one) return { act: one };
  if (a === "H") return { error: "NOT AVAILABLE" };     // angulation
  if (a === "O") return { act: "sort", key: "boundary", mine: false };
  if (a === "OS") return { act: "sort", key: "sector", mine: false };
  const m = /^O(S?)([BTCAD])$/.exec(a);
  if (m) return { act: "sort", key: SORT[m[2]], mine: !!m[1] };
  return { act: "find", flid: a };
}

// AM <FLID> <field name or number> <value>, one field per command like CRC's. ch: changes for planSendAmend.
const FIELD = { 3: "TYP", 4: "BCN", 5: "SPD", 8: "ALT", 10: "RTE", 11: "RMK" };
function parseAmend(s) {
  const m = /^AM\s+(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(s);
  if (!m) return { error: /^AM\s+\S+$/.test(s) ? "FORMAT" : "NO FLID" };
  const [, flid, f, rest] = m, v = (rest || "").trim(), key = FIELD[+f] || f;
  const ok = (ch) => ({ act: "amend", flid, ch });
  if (key === "RMK") return ok({ rmk: v.replace(/^\+\+(.*?)(\+\+)?$/, "$1").trim() });
  if (!Object.values(FIELD).includes(key)) return { error: "ILL FIELD" };
  if (!v) return { error: "NO VALUE" };
  if (key === "TYP") return /^(?:[HJ]\/)?[A-Z][A-Z0-9]{1,3}(?:\/[A-Z])?$/.test(v) ? ok({ type: v }) : { error: "ILL TYPE" };
  if (key === "BCN") return /^[0-7]{4}$/.test(v) ? ok({ bcn: v }) : { error: "ILL CODE" };
  if (key === "SPD") return /^\d{2,3}$/.test(v) && +v >= 40 ? ok({ spd: +v }) : { error: "ILL SPD" };
  if (key === "ALT") return /^\d{2,3}$/.test(v) && +v >= 10 && +v <= 600 ? ok({ alt: +v }) : { error: "ILL ALT" };
  return /^[A-Z0-9 .\/]+[\]\u2193]?$/.test(v) ? ok({ route: v }) : { error: "ILL ROUTE" };
}

// QP <sector> <FLID> | QP A [<sector>] <FLID> | QP <FLID>
function parsePointOut(t) {
  if (!t.length) return { error: "NO FLID" };
  const flid = t[t.length - 1], a = t.slice(0, -1), sec = (s) => /^(?:\d{1,2}|[A-Z]\d{1,2}|\d{1,2}[A-Z]|\d[A-Z]\d{2})$/.test(s);
  if (!a.length || (a.length === 1 && (a[0] === "A" || sec(a[0]))) || (a.length === 2 && a[0] === "A" && sec(a[1])))
    return { act: "pointout", flid, arg: a.join(" ") };
  return { error: a.length === 1 && /^[JT]$/.test(a[0]) ? "NOT AVAILABLE" : "FORMAT" };
}

/**
 * CRC's AM RTE rules: an element that is on the route joins there, otherwise the new part replaces that end of it.
 * current: "KBOS SSOXS SEY PARCH3 KJFK", typed "SEY.ROBER2" -> "KBOS SSOXS SEY ROBER2 KJFK". A last element that is an
 * airport changes the destination. null: nothing usable.
 */
export function mergeRoute(current, typed, dep, arr) {
  const split = (s) => String(s || "").toUpperCase().replace(/[\]\u2193]$/, "").split(/[\s.]+/).filter(Boolean);
  let n = split(typed), to = arr || "";
  const body = split(current).filter((x, i, L) => !(i === 0 && x === dep) && !(i === L.length - 1 && x === arr));
  const whole = !!n.length && n[0] === dep;
  if (whole) n = n.slice(1);
  const last = n[n.length - 1] || "", apt = /^[KPCMT][A-Z]{3}$/.test(last);
  if (apt) { to = last; n = n.slice(0, -1); }
  if (!n.length && !apt) return null;
  const i = whole || !n.length ? -1 : body.indexOf(n[0]), j = apt || !n.length ? -1 : body.lastIndexOf(n[n.length - 1]);
  const head = !n.length && !whole ? body : i >= 0 ? body.slice(0, i) : [], tail = j >= 0 && j >= i ? body.slice(j + 1) : [];
  return [dep, ...head, ...n, ...tail, to].filter(Boolean).join(" ");
}
