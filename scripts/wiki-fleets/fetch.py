"""Fetch the Wikipedia article (wikitext) of every Tropo airline into a cache folder.
usage: python3 fetch.py tropo/data/airlines.json <cache dir> [file of extra article titles]
Finds the article through Wikipedia's "List of airline codes" pages (ICAO code -> article), then the
airline's name, and keeps it only if its infobox carries the same ICAO code. One request a second."""
import json, os, re, sys, time, hashlib, urllib.request, urllib.parse, urllib.error

AIRLINES, CACHE = sys.argv[1], sys.argv[2]
UA = "FleetListCheck/1.0 (airline fleet comparison script)"
os.makedirs(CACHE, exist_ok=True)

def path(title): return os.path.join(CACHE, hashlib.sha1(title.encode()).hexdigest() + ".txt")
def raw(title):
    """Wikitext of a page, "" when it does not exist. Cached."""
    p = path(title)
    if os.path.exists(p): return open(p, encoding="utf8").read()
    url = "https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"), safe="()_,'") + "?action=raw"
    text = None
    for wait in (0, 5, 20, 60, 180):
        time.sleep(1 + wait)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                text = r.read().decode("utf8", "replace"); break
        except urllib.error.HTTPError as e:
            if e.code == 404: text = ""; break
            if e.code not in (429, 500, 502, 503): text = ""; break
        except Exception: pass
    if text is None: return None          # gave up for now: not cached
    open(p, "w", encoding="utf8").write(text)
    return text
def page(title, depth=0):
    """(final title, text) following redirects."""
    t = raw(title)
    if t is None: return title, None
    m = re.match(r"\s*#REDIRECT\s*\[\[([^\]|#]+)", t, re.I)
    if m and depth < 3: return page(m.group(1).strip(), depth + 1)
    return title, t

# ICAO code -> article titles, from the lists of airline codes
by_code = {}
for letter in ["0–9"] + [chr(c) for c in range(65, 91)]:
    _, t = page(f"List of airline codes ({letter})")
    for row in (t or "").split("\n|-"):
        cells = [c.strip() for c in re.split(r"\n\||\|\|", row)]
        if len(cells) < 4: continue
        for i, c in enumerate(cells[:4]):
            if re.fullmatch(r"[A-Z0-9]{3}", c):
                for link in re.findall(r"\[\[([^\]|#]+)", " ".join(cells[i + 1:i + 3])):
                    by_code.setdefault(c, []).append(link.strip())
                break
print(len(by_code), "codes with an article in the code lists", flush=True)

def has_icao(text, code):
    return bool(re.search(r"\|\s*ICAO\s*=[^\n|]{0,40}\b" + code + r"\b", text))

out = {}
airlines = json.load(open(AIRLINES, encoding="utf8"))["airlines"]
for n, a in enumerate(airlines):
    code, name = a["code"], a["name"]
    # The airline's own name first; then the code lists, which also hold closed airlines that had the same code.
    own = [name, name + " (airline)", re.sub(r"\s+(Airlines?|Airways|Air Lines)$", "", name) + " (airline)"]
    found = None
    for c in dict.fromkeys(own + by_code.get(code, [])):
        title, text = page(c)
        if not text or not has_icao(text, code): continue
        if c not in own and re.search(r"\|\s*ceased\s*=\s*[^\s|}]", text): continue
        found = title; break
    out[code] = found
    if n % 25 == 0: print(n, code, found, flush=True)
    json.dump(out, open(os.path.join(CACHE, "_titles.json"), "w"), indent=0)
# Separate "... fleet" articles (big airlines keep their fleet table there).
for extra in sys.argv[3:]:
    for line in open(extra, encoding="utf8"):
        if line.strip(): page(line.strip())
print("found", sum(1 for v in out.values() if v), "of", len(out))
