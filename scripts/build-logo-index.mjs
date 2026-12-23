// Builds data/logos/index.json for the Cab View's tail logos from data/logos/sources.json (kept by hand:
// {airlines: {ICAO: {source, tail, name?}}}) and the PNG files next to it (their pixel sizes).
// Run: node scripts/build-logo-index.mjs   (scripts/test-cab-view.mjs checks the index is up to date)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "logos");

/** Width and height of a PNG from its IHDR chunk. */
export function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

export function buildIndex(dir = DIR) {
  const src = JSON.parse(readFileSync(join(dir, "sources.json"), "utf8"));
  const airlines = {};
  for (const code of Object.keys(src.airlines).sort()) {
    const a = src.airlines[code];
    const file = code + ".png";
    const entry = { tail: a.tail };
    if (existsSync(join(dir, file))) Object.assign(entry, { file }, pngSize(readFileSync(join(dir, file))));
    if (a.source) entry.source = a.source;
    airlines[code] = entry;
  }
  return { note: src.note, airlines };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const idx = buildIndex();
  writeFileSync(join(DIR, "index.json"), JSON.stringify(idx, null, 0).replace(/\},"/g, '},\n"') + "\n");
  const n = Object.values(idx.airlines);
  console.log("index.json: " + n.length + " airlines, " + n.filter((a) => a.file).length + " with a logo");
}
