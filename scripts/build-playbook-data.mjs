#!/usr/bin/env node
/**
 * Build the FAA National Severe Weather Playbook for the Command Center
 * (command-center.html, PLAYBOOK window).
 *
 * Source: the ATCSCC playbook at https://www.fly.faa.gov/playbook/ (public,
 * one HTML page per play, listed by playbookMenu?active=1). Each play is
 * reduced to its name, impacted area, facilities and route rows
 * (origin, filters, route, destination, remarks).
 *
 * Usage:
 *   node scripts/build-playbook-data.mjs
 *
 * Writes data/playbook/plays.json. Refresh with the playbook's 56-day cycle.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "..", "data", "playbook", "plays.json");
const BASE = "https://www.fly.faa.gov";

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "vatflow-playbook-build" } });
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return await res.text();
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

const decode = (s) =>
  s
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();

/** Parse one play page into { area, facilities, instructions, routes }. Exported for tests. */
export function parsePlay(html) {
  const text = decode(html);
  const area = (text.match(/Impacted Area or Flow:\s*(.*?)\s*Facilities Included:/) || [])[1] || "";
  const facilities = ((text.match(/Facilities Included:\s*([A-Z0-9 /]*?)\s+(?:Instructions:|ROUTE\b|ORIGIN\b)/) || [])[1] || "")
    .split(/[\s/]+/)
    .filter(Boolean);
  const instructions = ((text.match(/Instructions:\s*(.*?)\s+ROUTE\s+ORIGIN\b/) || [])[1] || "").trim();
  const routes = [];
  let cols = null; // header names in column order, from the play's own header row
  for (const tr of html.split(/<tr\b/i).slice(1)) {
    const cells = tr
      .split(/<td\b/i)
      .slice(1)
      .map((c) => decode(c.slice(c.indexOf(">") + 1).split(/<\/td>/i)[0]));
    if (!cells.length) continue;
    if (cells.includes("ORIGIN") && cells.includes("ROUTE")) {
      cols = cells.map((c) => c.toLowerCase());
      continue;
    }
    if (!cols || cells.length !== cols.length) continue;
    const row = { origin: "", filters: "", route: "", dest: "", remarks: "" };
    cols.forEach((name, i) => {
      if (name in row) row[name] = cells[i];
    });
    if (!/[A-Z0-9]{2,}/.test(row.route)) continue;
    routes.push(row);
  }
  return { area, facilities, instructions, routes };
}

async function main() {
  const menu = await get(`${BASE}/playbook/playbookMenu?active=1`);
  const entries = [...menu.matchAll(/href="\/playbook\/playbook\?playkey=(\d+)"[^>]*>([^<]+)</g)].map((m) => ({
    key: m[1],
    name: decode(m[2]),
  }));
  const cycle = decode((menu.match(/Change for ([^<]+)</) || [])[1] || "");
  console.log(`${entries.length} plays (change for ${cycle || "?"})`);
  const plays = [];
  let i = 0;
  const queue = [...entries];
  async function worker() {
    while (queue.length) {
      const e = queue.shift();
      const html = await get(`${BASE}/playbook/playbook?playkey=${e.key}`);
      const p = parsePlay(html);
      plays.push({ name: e.name, ...p });
      if (++i % 50 === 0) console.log(`  ${i}/${entries.length}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  plays.sort((a, b) => a.name.localeCompare(b.name));
  mkdirSync(dirname(OUT), { recursive: true });
  const out = { source: `${BASE}/playbook/`, cycle, builtAt: new Date().toISOString().slice(0, 10), plays };
  writeFileSync(OUT, JSON.stringify(out) + "\n");
  console.log(`wrote ${OUT}: ${plays.length} plays, ${plays.reduce((n, p) => n + p.routes.length, 0)} routes`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
