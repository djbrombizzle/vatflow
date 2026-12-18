/**
 * FSM advisory texts (Coversheet > Preview Advisory), in the formats of the FSM User's Guide v13.0:
 * Figure 11-5 / 15-6 (program), Figure 16-9 (compression), Figure 19-8 (ground stop). The first line
 * carries the advisory number the way ATCSCC advisories do ("ATCSCC ADVZY 012 LAX/ZLA 08/03/2010 …"),
 * so the Command Center OIS lists them like its own. The last line is the valid period:
 * ddhhmm (sent) - ddhhmm (Valid Until). Long lines wrap at 68 columns with a one-space indent.
 * Pure functions: tested by scripts/test-fsm.mjs.
 */
import { ddhhmm, ddSlashHhmm } from "./fsm-core.js";

const MIN = 60e3;
const p2 = (n) => String(n).padStart(2, "0");
const pad3 = (n) => String(n || 0).padStart(3, "0");
const mmddyyyy = (ms) => { const d = new Date(ms); return `${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${d.getUTCFullYear()}`; };
const hhmmZ = (ms) => { const d = new Date(ms); return `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}Z`; };
const bare = (apt) => String(apt || "").replace(/^K(?=[A-Z0-9]{3}$)/, "");

/** "LABEL: text" wrapped at 68 columns; continuation lines start with one space (Figure 11-5). */
export function wrapLine(label, text, width = 68) {
  const words = `${label}${text || ""}`.split(/ +/).filter(Boolean);
  const out = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > width) { out.push(cur); cur = " " + w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  if (!out.length) out.push(label.trim());
  return out.join("\n");
}

/** Respond By default: now + 30 min, rounded up to the next quarter hour (1812 → 1845). */
export function defaultRespondBy(now) {
  const q = 15 * MIN;
  return Math.ceil((now + 30 * MIN) / q) * q;
}
/**
 * Valid Until default: the program end; for a proposed program Respond By + 30 min rounded up to
 * the end of the hour (1845 → 1959), when that is later. ms.
 */
export function defaultValidUntil(now, end, proposed) {
  if (!proposed) return end + 60 * MIN;
  const rb = defaultRespondBy(now) + 30 * MIN;
  const eoh = Math.ceil(rb / 3600e3) * 3600e3 - MIN;
  return Math.max(eoh, end);
}

/** Causal factors (Coversheet Impacting Condition). Cause lists by Category. */
export const CATEGORIES = ["", "Equipment", "Other", "Runway/Taxi", "Volume/Center", "Volume/Terminal", "Weather"];
export const CAUSES = {
  "": [""],
  Equipment: ["", "Equipment", "Outage", "Radar", "Communications", "ILS", "Lighting", "Navaid"],
  Other: ["", "Other", "Airshow", "Security", "VIP Movement", "Military Operations", "Fly-In / Event", "Staffing"],
  "Runway/Taxi": ["", "Runway Construction", "Runway Closure", "Taxiway Closure", "Snow Removal", "Disabled Aircraft", "Runway Configuration"],
  "Volume/Center": ["", "Volume", "Compacted Demand", "Multi-Taxi", "Event"],
  "Volume/Terminal": ["", "Volume", "Compacted Demand", "Multi-Taxi", "Event"],
  Weather: ["", "Thunderstorms", "Low Ceilings", "Fog", "Wind", "Snow/Ice", "Rain", "Low Visibility", "Tornado/Hurricane"],
};
export const PROBABILITIES = ["NONE", "LOW", "MEDIUM", "HIGH"];
export const impactingCondition = (cat, cause) => (cat ? `${cat.toUpperCase()} / ${(cause || cat).toUpperCase()}` : "");

const firstLine = (num, element, artcc, now, title) => `ATCSCC ADVZY ${pad3(num)} ${bare(element)}${artcc ? "/" + artcc : ""} ${mmddyyyy(now)} ${title}`;
const tail = (now, validUntil) => `${ddhhmm(now)}-${ddhhmm(validUntil)}`;

/**
 * GDP advisory (actual or proposed). o: {num, apt, artcc, now, type ("GDP-DAS"|"GDP-UDP"|"GDP-GAAP"),
 * start, end, cumStart, rates[], scopeText, canadian, maxDelay, avgDelay, delayLimit, condition,
 * comments, proposed, respondBy, validUntil, revision}
 */
export function gdpAdvisoryText(o) {
  const ant = o.proposed ? "ANTICIPATED " : "";
  const mode = String(o.type || "GDP-DAS").replace(/^GDP-/, "");
  const rates = (o.rates || []).map((r) => +r || 0);
  const rateText = rates.length && rates.every((r) => r === rates[0]) ? String(rates[0]) : rates.join("/");
  const lines = [
    firstLine(o.num, o.apt, o.artcc, o.now, `CDM ${o.proposed ? "PROPOSED " : ""}${o.revision ? "REVISED " : ""}GROUND DELAY PROGRAM`),
    `CTL ELEMENT: ${bare(o.apt)}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${hhmmZ(o.now)}`,
    `DELAY ASSIGNMENT MODE: ${mode}`,
    `ARRIVALS ESTIMATED FOR: ${ddSlashHhmm(o.start)}Z - ${ddSlashHhmm(o.end)}Z`,
    `${ant}CUMULATIVE PROGRAM PERIOD: ${ddSlashHhmm(o.cumStart ?? o.start)}Z - ${ddSlashHhmm(o.end)}Z`,
    wrapLine(`${ant}PROGRAM RATE: `, rateText),
    mode === "GAAP" || mode === "UDP" ? `${ant}DELAY LIMIT: ${o.delayLimit ?? 180}` : "",
    `FLT INCL: ALL CONTIGUOUS US DEP`,
    wrapLine("DEP SCOPE: ", o.scopeText || "ALL CONTIGUOUS US DEP"),
    wrapLine("CANADIAN DEP ARPTS INCLUDED: ", (o.canadian || []).length ? o.canadian.join(" ") : "NONE"),
    `${ant}MAXIMUM DELAY: ${o.maxDelay ?? 0}`,
    `${ant}AVERAGE DELAY: ${o.avgDelay ?? 0}`,
    wrapLine("IMPACTING CONDITION: ", o.condition || ""),
    wrapLine("COMMENTS: ", o.comments || ""),
    o.proposed && o.respondBy ? `USER UPDATES MUST BE RECEIVED BY: ${ddSlashHhmm(o.respondBy)}Z` : "",
    tail(o.now, o.validUntil ?? o.end),
  ];
  return lines.filter((l) => l !== "").join("\n");
}

/**
 * Ground stop advisory (Figure 19-8). o: {num, apt, artcc, now, start, end, tier, centers[], airports[],
 * prev: {total, max, avg}, total, max, avg, probability, condition, comments, proposed, respondBy, validUntil}
 */
export function gsAdvisoryText(o) {
  const head = o.tier && o.tier !== "Manual" ? `(${o.tier})` : "(MANUAL)";
  const fac = [...(o.centers || []), ...(o.airports || [])].join(" ") || "ALL";
  const p = o.prev || { total: 0, max: 0, avg: 0 };
  const lines = [
    firstLine(o.num, o.apt, o.artcc, o.now, `CDM ${o.proposed ? "PROPOSED " : ""}GROUND STOP`),
    `CTL ELEMENT: ${bare(o.apt)}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${hhmmZ(o.now)}`,
    `GROUND STOP PERIOD: ${ddSlashHhmm(o.start)}Z - ${ddSlashHhmm(o.end)}Z`,
    wrapLine("DEP FACILITIES INCLUDED: ", `${head} ${fac}`),
    `PREVIOUS TOTAL, MAXIMUM, AVERAGE DELAYS: ${p.total} / ${p.max} / ${p.avg}`,
    `NEW TOTAL, MAXIMUM, AVERAGE DELAYS: ${o.total ?? 0} / ${o.max ?? 0} / ${o.avg ?? 0}`,
    `PROBABILITY OF EXTENSION: ${(o.probability || "MEDIUM").toUpperCase()}`,
    wrapLine("IMPACTING CONDITION: ", o.condition || ""),
    wrapLine("COMMENTS: ", o.comments || ""),
    o.proposed && o.respondBy ? `USER UPDATES MUST BE RECEIVED BY: ${ddSlashHhmm(o.respondBy)}Z` : "",
    tail(o.now, o.validUntil ?? o.end),
  ];
  return lines.filter((l) => l !== "").join("\n");
}

export const COMPRESSION_COMMENT = "USERS ARE ADVISED TO RESUME SUBSTITUTIONS, COMPRESSION PROCESSING COMPLETE AND REVISED EDCT'S SENT.";

/** Compression advisory (Figure 16-9). o: {num, apt, artcc, now, start, end, cumStart, cumEnd, condition, comments, validUntil} */
export function compressionAdvisoryText(o) {
  return [
    firstLine(o.num, o.apt, o.artcc, o.now, "CDM COMPRESSION"),
    `CTL ELEMENT: ${bare(o.apt)}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${hhmmZ(o.now)}`,
    `COMPRESSION PERIOD: ${ddSlashHhmm(o.start)}Z - ${ddSlashHhmm(o.end)}Z`,
    `CUMULATIVE PROGRAM PERIOD: ${ddSlashHhmm(o.cumStart ?? o.start)}Z - ${ddSlashHhmm(o.cumEnd ?? o.end)}Z`,
    wrapLine("IMPACTING CONDITION: ", o.condition || ""),
    wrapLine("COMMENTS: ", o.comments ?? COMPRESSION_COMMENT),
    tail(o.now, o.validUntil ?? o.end),
  ].filter((l) => l !== "").join("\n");
}

/**
 * Purge (cancellation) advisory: the guide has no figure for it; written like the others.
 * o: {num, apt, artcc, now, program ("GDP"|"GS"), start, end, condition, comments, validUntil}
 */
export function purgeAdvisoryText(o) {
  const what = o.program === "GS" ? "GROUND STOP" : "GROUND DELAY PROGRAM";
  return [
    firstLine(o.num, o.apt, o.artcc, o.now, `CDM ${what} CANCELLED`),
    `CTL ELEMENT: ${bare(o.apt)}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${hhmmZ(o.now)}`,
    o.start ? `${o.program === "GS" ? "GROUND STOP" : "CUMULATIVE PROGRAM"} PERIOD: ${ddSlashHhmm(o.start)}Z - ${ddSlashHhmm(o.end)}Z` : "",
    `${what} CANCELLED AT: ${ddSlashHhmm(o.now)}Z`,
    o.program === "GS" ? "FLIGHTS MAY DEPART AT THEIR OWN TIMES" : "EDCTS ARE CANCELLED: FLIGHTS MAY DEPART AT THEIR OWN TIMES",
    wrapLine("IMPACTING CONDITION: ", o.condition || ""),
    wrapLine("COMMENTS: ", o.comments || ""),
    tail(o.now, o.validUntil ?? o.now + 60 * MIN),
  ].filter((l) => l !== "").join("\n");
}
