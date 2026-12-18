"""Read the current fleet out of cached Wikipedia airline articles.
usage: python3 -I parse.py <cache dir> [--need | --out tropo/data-src/fleets-wiki.json]
(--need prints the "... fleet" articles still to fetch: pass that list to fetch.py as a third argument, then run again)
Writes <cache dir>/_fleets.json: {ICAO code: {"title", "types": [...], "unknown": [names not mapped], "from": article}}"""
import hashlib, html, json, os, re, sys

CACHE = sys.argv[1]

def cached(title):
    p = os.path.join(CACHE, hashlib.sha1(title.encode()).hexdigest() + ".txt")
    if not os.path.exists(p): return None
    t = open(p, encoding="utf8").read()
    m = re.match(r"\s*#REDIRECT\s*\[\[([^\]|#]+)", t, re.I)
    return cached(m.group(1).strip()) if m else t

# Aircraft name -> ICAO type. First match wins, so the specific ones come first.
TYPES = [
    (r"a220.?100|cs100|bd.?500.?1a10", "BCS1"), (r"a220.?300|cs300|bd.?500.?1a11", "BCS3"), (r"a220", "BCS3"),
    (r"a318", "A318"), (r"a319.?neo", "A19N"), (r"a319", "A319"), (r"a320.?neo", "A20N"), (r"a320", "A320"),
    (r"a321.?(neo|lr|xlr)", "A21N"), (r"a321", "A321"),
    (r"a300", "A306"), (r"a310", "A310"),
    (r"a330.?200|a330.?mrtt", "A332"), (r"a330.?300", "A333"), (r"a330.?800", "A338"), (r"a330.?900|a330.?neo", "A339"), (r"a330.?743|beluga ?xl", "A337"), (r"a330", "A333"),
    (r"a340.?200", "A342"), (r"a340.?300", "A343"), (r"a340.?500", "A345"), (r"a340.?600", "A346"), (r"a340", "A343"),
    (r"a350.?1000", "A35K"), (r"a350", "A359"), (r"a380", "A388"),
    (r"717", "B712"), (r"727", "B722"), (r"737.?200", "B732"),
    (r"737.?max.?7", "B37M"), (r"737.?max.?9", "B39M"), (r"737.?max.?10", "B3XM"), (r"737.?max|737.?8.?200|737.?8\b(?!00)", "B38M"),
    (r"737.?300", "B733"), (r"737.?400", "B734"), (r"737.?500", "B735"), (r"737.?600", "B736"), (r"737.?700|737.?bbj", "B737"), (r"737.?800", "B738"), (r"737.?900", "B739"),
    (r"747.?400", "B744"), (r"747.?8", "B748"),
    (r"757.?300", "B753"), (r"757", "B752"),
    (r"767.?200", "B762"), (r"767.?400", "B764"), (r"767", "B763"),
    (r"777.?200.?lr|777.?f\b|777f|777.?200.?f|777.?freighter", "B77L"), (r"777.?300.?er", "B77W"), (r"777.?300", "B773"), (r"777.?200", "B772"),
    (r"787.?8", "B788"), (r"787.?10", "B78X"), (r"787.?9", "B789"),
    (r"atr.?42.?(300|320)", "AT43"), (r"atr.?42.?500", "AT45"), (r"atr.?42", "AT46"),
    (r"atr.?72.?(200|201|202|210|211|212)\b(?!a)", "AT72"), (r"atr.?72.?(500|212a)", "AT75"), (r"atr.?72", "AT76"),
    (r"(dash.?8|dhc.?8|q).?40[0-2]|q400", "DH8D"), (r"(dash.?8|dhc.?8|q).?3[01]\d|q300", "DH8C"), (r"(dash.?8|dhc.?8|q).?20\d|q200", "DH8B"), (r"(dash.?8|dhc.?8).?10\d|q100", "DH8A"),
    (r"crj.?1000", "CRJX"), (r"crj.?900|crj.?705", "CRJ9"), (r"crj.?700|crj.?550", "CRJ7"), (r"crj.?200|crj.?440", "CRJ2"), (r"crj.?100", "CRJ1"),
    (r"e.?190.?e2|e190.?e2|190.?e2", "E290"), (r"e.?195.?e2|195.?e2", "E295"),
    (r"(embraer|erj|e).?170", "E170"), (r"(embraer|erj|e).?175", "E75L"), (r"(embraer|erj|e).?190", "E190"), (r"(embraer|erj|e).?195", "E195"),
    (r"(erj|emb|embraer).?135|(erj|emb|embraer).?140", "E135"), (r"(erj|emb|embraer).?145", "E145"), (r"(emb|embraer).?120|brasilia", "E120"),
    (r"saab.?2000", "SB20"), (r"saab.?340", "SF34"),
    (r"fokker.?50", "F50"), (r"fokker.?70", "F70"), (r"fokker.?100", "F100"),
    (r"(bae|british aerospace).?146.?100", "B461"), (r"(bae|british aerospace).?146.?200", "B462"), (r"(bae|british aerospace).?146", "B463"),
    (r"rj.?85", "RJ85"), (r"rj.?100", "RJ1H"),
    (r"superjet|ssj.?100|sj.?100", "SU95"), (r"arj.?21|c909", "AJ27"), (r"c919", "C919"),
    (r"md.?11", "MD11"), (r"md.?82", "MD82"), (r"md.?83", "MD83"), (r"md.?88", "MD88"), (r"md.?90", "MD90"), (r"dc.?10", "DC10"),
    (r"il.?96", "IL96"), (r"il.?76", "IL76"), (r"an.?124", "A124"),
    (r"ma.?60\b", "MA60"), (r"(dornier|do).?228", "D228"), (r"islander|bn.?2", "BN2P"), (r"metro", "SW4"), (r"(beech\w*|model).?99\b", "BE99"),
    (r"skycourier|cessna.?408", "C408"), (r"yak.?40", "YK40"), (r"yak.?42", "YK42"), (r"dc.?3\b", "DC3"), (r"l.?410|let.?410", "L410"),
    (r"an.?24", "AN24"), (r"an.?26", "AN26"), (r"an.?12", "AN12"), (r"an.?148", "A148"), (r"tu.?204", "T204"), (r"bandeirante|emb.?110", "E110"),
    (r"jetstream.?3[12]", "JS32"), (r"dornier.?328|do.?328|328jet", "J328"), (r"(short|sd).?360", "SH36"), (r"q.?series|dash.?8.?300", "DH8C"),
    (r"king air.?(300|350)", "B350"),
    (r"1900", "B190"), (r"208|caravan", "C208"), (r"twin otter|dhc.?6", "DHC6"), (r"pc.?12", "PC12"), (r"pc.?24", "PC24"),
    (r"king air.?(200|250|b200)", "BE20"), (r"jetstream.?41", "JS41"), (r"p2012", "P212"), (r"dornier.?328|do.?328", "J328"),
]
TYPES = [(re.compile(p, re.I), t) for p, t in TYPES]

def plain(cell):
    cell = html.unescape(cell)
    cell = re.sub(r"<ref[^>]*/>|<ref[^>]*>.*?</ref>", "", cell, flags=re.S)
    cell = re.sub(r"<!--.*?-->", "", cell, flags=re.S)
    cell = re.sub(r"\{\{(?:nowrap|nobr|small)\|([^{}]*)\}\}", r"\1", cell, flags=re.I)
    cell = re.sub(r"\{\{[^{}]*\}\}", "", cell)
    cell = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", cell)
    cell = re.sub(r"<[^>]+>", " ", cell)
    return re.sub(r"'{2,}", "", cell).strip()
def pieces(cell):
    """A cell as the separate things it names: every link (shown text, then target with its anchor), then the plain text split on line breaks and commas."""
    cell = re.sub(r"<ref[^>]*/>|<ref[^>]*>.*?</ref>", "", html.unescape(cell), flags=re.S)
    out = []
    for m in re.finditer(r"\[\[([^\]|]*)(?:\|([^\]]*))?\]\]", cell):
        out.append((m.group(2) or m.group(1), m.group(1).replace("#", " ")))
    for part in re.split(r"<br\s*/?>|,|;|\band\b", re.sub(r"\[\[[^\]]*\]\]", " ", cell)):
        if plain(part): out.append((plain(part), ""))
    return out
def types_in(cell):
    """Every type a cell names. A link counts once: its shown text, or its target when the text alone says nothing ("300 Series")."""
    found = []
    for shown, target in pieces(cell):
        t = type_of(shown) or (type_of(target + " " + shown) if target else None)
        if t: found.append(t)
    return list(dict.fromkeys(found))

def type_of(name):
    for rx, t in TYPES:
        if rx.search(name): return t
    return None

HEAD = re.compile(r"^(={2,6})\s*(.*?)\s*\1\s*$", re.M)
OLD = re.compile(r"former|histor|retired|previous|past|former|develop|order|future|planned|plans|livery|special|gallery|accident|incident|cabin|class|service|naming|maintenance|notes|references", re.I)

def fleet_text(text, whole=False):
    """The wikitext of the current-fleet section(s). whole: a dedicated fleet article, everything but its old parts."""
    heads = [(m.start(), m.end(), len(m.group(1)), plain(m.group(2))) for m in HEAD.finditer(text)]
    heads.append((len(text), len(text), 0, ""))
    out = [text[:heads[0][0]]] if whole else []
    keep = None    # level of the fleet heading we are inside (a fleet article: 1, the whole page)
    skip = None    # level of an old/orders heading inside it: its sub-sections go with it
    if whole: keep = 1
    for i, (s, e, lvl, title) in enumerate(heads[:-1]):
        body = text[e:heads[i + 1][0]]
        if skip is not None and lvl > skip: continue
        skip = None
        if keep is not None and lvl <= keep: keep = None
        if keep is None:
            if re.search(r"fleet|aircraft", title, re.I) and not OLD.search(title): keep = lvl
            else: continue
        elif OLD.search(title):
            skip = lvl
            continue
        out.append(body)
    return "\n".join(out)

def split_cells(row):
    cells = []
    for line in row.split("\n"):
        if not line.startswith(("|", "!")) or line.startswith(("|+", "|}", "{|")):
            if cells and line.strip() and not line.startswith(("{|", "|}")): cells[-1] += " " + line
            continue
        for c in re.split(r"\|\||!!", line[1:]):
            # drop cell attributes: style="..." | value
            m = re.match(r"\s*(?:[a-z-]+\s*=\s*(?:\"[^\"]*\"|\S+)\s*)+\|(?!\|)(.*)$", c, re.S)
            cells.append(m.group(1) if m else c)
    return cells

def read_fleet(section):
    types, unknown = [], []
    for table in re.findall(r"\{\|.*?\n\|\}", section, flags=re.S):
        head = [plain(c).lower() for line in table[:1500].split("\n") if line.startswith("!") for c in re.split(r"!!|\|\|", line[1:])]
        head = [re.sub(r"^.*\|", "", h).strip() for h in head]
        if any(h in ("retired", "registration", "tail number", "msn") for h in head): continue   # a former fleet, or a list of airframes
        for row in re.split(r"\n\|-[^\n]*", table)[1:]:
            cells = split_cells(row)
            if not cells: continue
            name = plain(cells[0])
            if not name or re.fullmatch(r"total.*|[\d\s—–-]*", name, re.I): continue
            ts = [type_of(name)] if type_of(name) else types_in(cells[0])
            # A family name only ("Boeing 737 Classic", "Dash 8"): the variants are in a later column.
            generic = re.search(r"family|classic|next generation|dash 8$|^boeing 7\d7$|^airbus a3\d0$|king air$|atr$|e-?jet", name, re.I) or not ts
            if generic:
                later = [t for c in cells[1:] for t in types_in(c) if not re.search(r"replac|retire|order|deliver", plain(c), re.I) or len(plain(c)) < 40]
                if later: ts = later
            # The first number after the name is the count in service; "—" or 0 means on order only.
            count = None
            for c in cells[1:4]:
                v = plain(c)
                m = re.match(r"(\d+)", v)
                if m: count = int(m.group(1)); break
                if re.fullmatch(r"[—–\-−]|n/?a|tba|tbd|", v, re.I): count = 0; break
            if count == 0: continue
            if ts: types += ts
            elif len(name) < 60: unknown.append(name)
    if not types:   # no table: a bulleted list ("* 3 ATR 72-600")
        for line in re.findall(r"^\*+\s*(.+)$", section, flags=re.M):
            types += types_in(line)[:1]
    return list(dict.fromkeys(types)), list(dict.fromkeys(unknown))

def main_fleet_article(text):
    """A separate "... fleet" article named by {{Main|...}} in the fleet section."""
    for m in re.finditer(r"\{\{\s*(?:main|main article|see also|further|excerpt)\s*\|([^{}]+)\}\}", text, re.I):
        for t in m.group(1).split("|"):
            t = t.strip()
            if re.search(r"\bfleet\b", t, re.I) and not re.search(r"former|histor|list of", t, re.I): return t.replace("_", " ")
    return None

titles = json.load(open(os.path.join(CACHE, "_titles.json")))
need, out = [], {}
for code, title in titles.items():
    if not title: continue
    text = cached(title)
    if not text: continue
    m = re.search(r"\|[ \t]*ceased[ \t]*=[ \t]*([^\n|<][^\n]{0,80}?\d{4})", text)
    if m:
        out[code] = {"title": title, "from": title, "types": [], "unknown": [], "ceased": plain(m.group(1)) or m.group(1)[:40]}
        continue
    section, src = fleet_text(text), title
    sub = main_fleet_article(section)
    if sub:
        t2 = cached(sub)
        if t2 is None: need.append(sub)
        elif t2: section, src = fleet_text(t2, whole=True), sub
    types, unknown = read_fleet(section)
    if not types and not sub:   # no table here: the airline may still have a "<name> fleet" article
        guess = title + " fleet"
        t2 = cached(guess)
        if t2 is None: need.append(guess)
        elif t2:
            section, src = fleet_text(t2, whole=True), guess
            types, unknown = read_fleet(section)
    unknown = [u for u in unknown if not re.fullmatch(r"aircraft|type|total.*", u, re.I)]
    out[code] = {"title": title, "from": src, "types": types, "unknown": unknown}
# Airlines whose article cannot be used as it stands.
SKIP = {"SHT": "shares the British Airways article, which lists the whole BA fleet",
        "JAF": "the fleet table in the article is broken (rows run together)"}
if "--out" in sys.argv:
    # {code: "TYPE TYPE"} for the schedule build, which uses it in place of its own fleet list.
    res = {c: " ".join(v["types"]) for c, v in sorted(out.items()) if v["types"] and c not in SKIP}
    json.dump(res, open(sys.argv[sys.argv.index("--out") + 1], "w"), indent=0, ensure_ascii=False)
    print(len(res), "fleets written")
elif "--need" in sys.argv:
    print("\n".join(dict.fromkeys(need)))
else:
    json.dump(out, open(os.path.join(CACHE, "_fleets.json"), "w"), indent=1, ensure_ascii=False)
    print(len(out), "articles,", sum(1 for v in out.values() if v["types"]), "with a fleet read,", len(set(need)), "fleet articles not fetched yet")
