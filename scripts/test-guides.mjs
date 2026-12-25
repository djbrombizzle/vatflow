// Position guides: every link, anchor and image must exist, and every guide must be in the nav. Run: node scripts/test-guides.mjs
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pages = ["guides.html", "guide-s1.html", "guide-s2.html", "guide-s3.html", "guide-c1.html"];
const read = (f) => readFileSync(join(root, f), "utf8");
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const nav = read("shared/vatflow-nav.js");
let checked = 0;
const bad = [];
const check = (ok, msg) => { checked++; if (!ok) bad.push(msg); };

for (const page of pages) {
  const html = read(page);
  const own = ids(html);
  check(new Set(own).size === own.length, `${page}: duplicate id`);
  check(nav.includes(`href: "${page}"`), `${page}: not in the nav`);
  check(!/\[\[|\]\]/.test(html), `${page}: unrendered markup`);
  for (const [, url] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    if (/^https?:/.test(url)) continue;
    const [path, hash] = url.split("#");
    let file = path ? decodeURIComponent(path) : page;
    if (existsSync(join(root, file)) && statSync(join(root, file)).isDirectory()) file = join(file, "index.html");
    check(existsSync(join(root, file)), `${page}: missing ${url}`);
    if (hash && existsSync(join(root, file))) check(ids(read(file)).includes(hash), `${page}: no anchor ${url}`);
  }
  for (const [tag] of html.matchAll(/<img[^>]*>/g)) check(/alt="[^"]+"/.test(tag), `${page}: image without alt`);
}
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log(`guides: ${checked} checks passed`);
