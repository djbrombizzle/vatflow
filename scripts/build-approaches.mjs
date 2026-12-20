#!/usr/bin/env node
/**
 * Build data/nav/approaches.json: instrument approach procedures by airport and runway, from the FAA CIFP.
 *
 *   node scripts/build-approaches.mjs                     # cycle from data/nav/meta.json (cifpCycleDate)
 *   node scripts/build-approaches.mjs --cycle 261126      # download CIFP_261126.zip
 *   node scripts/build-approaches.mjs --cifp /path/to/FAACIFP18
 *
 * Output: { cycle, built, source, airports: { ICAO: { "27L": [{id, type, name}], CIRCLING: [...] } } },
 * one line per airport. The CIFP has no minima: typical values are in shared/approach-minima.js.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cifpCycle, parseApproaches, readCifpLines } from "./lib/cifp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "data/nav/approaches.json");

const arg = name => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};

async function loadLines() {
  const local = arg("--cifp");
  if (local) return { lines: readCifpLines(local), source: local };
  let cycle = arg("--cycle");
  if (!cycle) {
    const meta = JSON.parse(readFileSync(join(ROOT, "data/nav/meta.json"), "utf8"));
    const [y, m, d] = String(meta.cifpCycleDate || "").split("-");
    if (!d) throw new Error("no --cycle and no cifpCycleDate in data/nav/meta.json");
    cycle = y.slice(2) + m + d;
  }
  if (!/^\d{6}$/.test(cycle)) throw new Error(`--cycle wants YYMMDD, got ${cycle}`);
  const url = `https://aeronav.faa.gov/Upload_313-d/cifp/CIFP_${cycle}.zip`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const dir = mkdtempSync(join(tmpdir(), "vatflow-cifp-"));
  try {
    const zip = join(dir, "cifp.zip");
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    execFileSync("unzip", ["-o", zip, "FAACIFP18", "-d", dir], { stdio: "pipe" });
    return { lines: readCifpLines(join(dir, "FAACIFP18")), source: url };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { lines, source } = await loadLines();
const airports = parseApproaches(lines);
const cycle = cifpCycle(lines);
const head = { cycle, built: new Date().toISOString().slice(0, 10), source: source.startsWith("http") ? source : "local FAACIFP18" };
const body = Object.entries(airports).map(([apt, rw]) => `${JSON.stringify(apt)}:${JSON.stringify(rw)}`).join(",\n");
const text = `${JSON.stringify(head).slice(0, -1)},"airports":{\n${body}\n}}\n`;
JSON.parse(text);
writeFileSync(OUT, text);
const n = Object.values(airports).reduce((s, rw) => s + Object.values(rw).reduce((t, a) => t + a.length, 0), 0);
console.log(`approaches.json: AIRAC ${cycle}, ${Object.keys(airports).length} airports, ${n} procedures, ${(text.length / 1024).toFixed(0)} KB`);
