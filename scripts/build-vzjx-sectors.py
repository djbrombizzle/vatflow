#!/usr/bin/env python3
"""
Build data/vzjx-sectors.geojson: vZJX's sector split for ZJX Crossings.

The shapes are VATFLOW's ZJX sector polygons (data/artcc-sectors-{low,high,uta}.geojson,
PERTI/vIFF), regrouped to match the vZJX SOP (vZJX-ZJX 7110.65Y v1.4) Chapter 3
sector charts: 3.1 Low, 3.2 High, 3.3 Ultra-High. The SOP's split differs from the
FAA one in places (Ozark 32 = 33+34 ultra-high, Knemo 51 = 52+35 ultra-high,
Green Cove 75 takes the 57 high sliver, Crestview 10 takes 09, Albany 12 takes 13,
Waycross 29 takes 79, Brunswick 53 / Jekyll 54 share one area). Altitude bands
come from the charts (hundreds of feet).

The gap VATFLOW's data leaves inside the Gulf part of ZJX (inside the C-shaped
FAA sector 30) is filled from the ZJX high boundary: the SOP charts show it as
Nepta 30 (SFC-FL360) and St. George 31 (FL370+).

Output features, properties {artcc, sector, stratum, floor, ceiling, source}:
  stratum LOW / HIGH / UTA: one feature per sector per SOP chart (map layers);
  stratum ALL: every area a sector owns at any altitude (route-through-sector test).

Needs shapely. Usage: python3 scripts/build-vzjx-sectors.py
"""
import json, os
from shapely.geometry import shape, mapping, MultiPolygon, Polygon
from shapely.ops import unary_union

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "data/vzjx-sectors.geojson")
SRC = "VATFLOW ZJX sectors (PERTI/vIFF) regrouped per vZJX SOP v1.4 Ch 3 charts"
TOP = 600

# SOP chart → {vZJX sector: ([source stratum:sector …], floor, ceiling)}
CHARTS = {
    "LOW": {
        "10": (["L09", "L10"], 0, 230), "12": (["L12", "L13"], 0, 230), "28": (["L28"], 0, 230),
        "29": (["L29", "L79"], 0, 230), "77": (["L77"], 0, 230), "88": (["L88"], 0, 260),
        "15": (["L15"], 0, 260), "14": (["L14"], 0, 260), "57": (["L57"], 0, 230),
        "53": (["L53", "L54"], 0, 90), "54": (["L53", "L54"], 100, 230),
        "71": (["L71"], 0, 230), "72": (["L72"], 0, 230), "73": (["L73"], 0, 230), "74": (["L74"], 0, 230),
        # High sectors that start at the surface (SOP 3.2: SFC-FL360 / SFC-FL340)
        "30": (["L30", "H30", "GAP"], 0, 360), "52": (["L52", "H52"], 0, 360),
        "35": (["L35", "H35"], 0, 360), "58": (["L58", "H58"], 0, 340),
    },
    "HIGH": {
        "11": (["H11"], 240, 340), "30": (["H30", "GAP"], 0, 360), "34": (["H34"], 240, 360),
        "33": (["H33"], 240, 360), "17": (["H17"], 240, 340), "16": (["H16"], 270, 340),
        "78": (["H78"], 240, 340), "50": (["H50"], 240, 340), "66": (["H66"], 240, 340),
        "47": (["H47"], 240, 340), "68": (["H68"], 240, 340), "58": (["H58"], 0, 340),
        "75": (["H75", "H57"], 240, 340), "52": (["H52"], 0, 360), "35": (["H35"], 0, 360),
    },
    "UTA": {
        "21": (["U11"], 350, TOP), "31": (["U30", "GAP"], 370, TOP), "32": (["U33", "U34"], 370, TOP),
        "85": (["U85"], 350, TOP), "86": (["U86"], 350, TOP), "87": (["U87"], 350, TOP),
        "49": (["U49"], 350, TOP), "65": (["U65"], 350, TOP), "48": (["U47"], 350, TOP),
        "67": (["U68"], 350, TOP), "76": (["U76"], 350, TOP), "51": (["U52", "U35"], 370, TOP),
    },
}


def load(stratum):
    g = json.load(open(os.path.join(ROOT, f"data/artcc-sectors-{stratum}.geojson")))
    out = {}
    for f in g["features"]:
        p = f["properties"]
        if str(p.get("artcc", "")).upper() != "ZJX":
            continue
        geom = shape(f["geometry"]).buffer(0)
        sec = str(p.get("sector", "")).zfill(2)
        out[sec] = unary_union([out[sec], geom]) if sec in out else geom
    return out


src = {"L": load("low"), "H": load("high"), "U": load("uta")}

# Gulf gap: ZJX high boundary minus every FAA sector, pieces touching sector 30.
bdry = next(shape(f["geometry"]) for f in json.load(open(os.path.join(ROOT, "data/artcc-boundaries-high.geojson")))["features"]
            if f["properties"].get("id") == "ZJX").buffer(0)
covered = unary_union([g for s in src.values() for g in s.values()])
rest = bdry.difference(covered)
pieces = list(rest.geoms) if hasattr(rest, "geoms") else [rest]
gap = unary_union([p for p in pieces if p.area > 0.05 and p.buffer(0.02).intersects(src["H"]["30"])])
print(f"gulf gap filled: {gap.area:.2f} sq deg")


def piece(key):
    if key == "GAP":
        return gap
    return src[key[0]][key[1:]]


def clean(geom):
    geom = geom.buffer(0.001).buffer(-0.001).simplify(0.002)
    polys = [geom] if isinstance(geom, Polygon) else [g for g in geom.geoms if isinstance(g, Polygon)]
    return MultiPolygon([Polygon(p.exterior) for p in polys if p.area > 0.002])


def rounded(geom):
    m = mapping(geom)
    return {"type": m["type"], "coordinates": [[[[round(x, 4), round(y, 4)] for x, y in ring] for ring in poly] for poly in m["coordinates"]]}


features, allby = [], {}
for stratum, secs in CHARTS.items():
    for sec, (keys, lo, hi) in secs.items():
        geom = clean(unary_union([piece(k) for k in keys]))
        allby.setdefault(sec, []).append(geom)
        features.append({"type": "Feature", "properties": {"artcc": "ZJX", "sector": sec, "stratum": stratum,
                         "floor": lo, "ceiling": hi, "source": SRC}, "geometry": rounded(geom)})
for sec, geoms in sorted(allby.items()):
    features.append({"type": "Feature", "properties": {"artcc": "ZJX", "sector": sec, "stratum": "ALL", "source": SRC},
                     "geometry": rounded(clean(unary_union(geoms)))})

with open(OUT, "w") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh, separators=(",", ":"))
print(f"{len(features)} features, {len(allby)} sectors → data/vzjx-sectors.geojson ({os.path.getsize(OUT) // 1024} KB)")
