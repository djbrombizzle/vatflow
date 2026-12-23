"""
VATFLOW Cab View - aircraft models, built by script in Blender.

One low-poly model per aircraft class of shared/cab-view-core.js (heavy, quad, narrow, regional, rearjet, turboprop,
bizjet, ga, heli), exported as data/models/aircraft-<class>.glb for shared/cab-view-3d.js. The sizes (length, span,
fuselage diameter, engines, wing and tail layout) are read from CLASSES in cab-view-core.js, so the models stay the size
the page expects. Generic shapes only: no airline liveries or makers' markings.

Run (Blender 4.2 or newer):
  blender --background --factory-startup --python scripts/blender/build-aircraft-models.py -- [out_dir]
out_dir defaults to data/models next to this script's repo.

What the page relies on (keep it):
  * Units are meters. Blender +Y is the nose, +X the right wing, Z up; the glTF export turns that into the page's
    axes (nose toward -z, y up). Wheels (or skids) touch z = 0.
  * Materials are named by part: body, tail (the fin: the page paints it in the airline's colour), engine, gear,
    window, rotor (propeller and rotor discs). The page swaps in its own materials by these names.
  * Empties light_left, light_right, light_tail, light_beacon and light_landing mark the navigation, tail, beacon and
    landing lights.
"""
import math
import os
import re
import sys

import bmesh
import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0]) if argv else os.path.join(REPO, "data", "models")

MATS = {  # name: (index, base colour) - the colours are only for viewing the file; the page uses its own
    "body": (0, (0.92, 0.93, 0.95, 1)), "tail": (1, (0.15, 0.3, 0.6, 1)), "engine": (2, (0.55, 0.58, 0.62, 1)),
    "gear": (3, (0.2, 0.2, 0.22, 1)), "window": (4, (0.05, 0.07, 0.1, 1)), "rotor": (5, (0.1, 0.1, 0.1, 1)),
}


def read_classes():
    """CLASSES from shared/cab-view-core.js -> {cls: {len, span, fusD, engines, wing, tail, prop, rear}}."""
    src = open(os.path.join(REPO, "shared", "cab-view-core.js"), encoding="utf-8").read()
    block = re.search(r"const CLASSES = \{(.*?)\n\};", src, re.S).group(1)
    out = {}
    for name, body in re.findall(r"^\s*(\w+):\s*\{([^}]*)\}", block, re.M):
        d = {}
        for k, v in re.findall(r"(\w+):\s*(\"[^\"]*\"|[\w.]+)", body):
            d[k] = v.strip('"') if v.startswith('"') else (v == "true" if v in ("true", "false") else float(v))
        out[name] = d
    return out


# ---------------------------------------------------------------------------- mesh building

class Builder:
    def __init__(self):
        self.bm = bmesh.new()

    def face(self, verts, mat, smooth=True):
        try:
            f = self.bm.faces.new(verts)
        except ValueError:
            return None
        f.material_index = MATS[mat][0]
        f.smooth = smooth
        return f

    def rings(self, rings, mat, cap_start=True, cap_end=True, smooth=True, pole_start=None, pole_end=None):
        """Loft through rings of points (equal counts, closed loops). Ends: a pole vertex, a flat cap, or open."""
        vs = [[self.bm.verts.new(p) for p in ring] for ring in rings]
        n = len(rings[0])
        for a, b in zip(vs, vs[1:]):
            for i in range(n):
                j = (i + 1) % n
                self.face([a[i], a[j], b[j], b[i]], mat, smooth)
        if pole_start is not None:
            p = self.bm.verts.new(pole_start)
            for i in range(n):
                self.face([p, vs[0][(i + 1) % n], vs[0][i]], mat, smooth)
        elif cap_start:
            self.face(list(reversed(vs[0])), mat, smooth)
        if pole_end is not None:
            p = self.bm.verts.new(pole_end)
            for i in range(n):
                self.face([vs[-1][i], vs[-1][(i + 1) % n], p], mat, smooth)
        elif cap_end:
            self.face(vs[-1], mat, smooth)

    def grid(self, pts, mat, smooth=True):
        """A patch from a 2-D grid of points (rows x cols)."""
        vs = [[self.bm.verts.new(p) for p in row] for row in pts]
        for r in range(len(vs) - 1):
            for c in range(len(vs[0]) - 1):
                self.face([vs[r][c], vs[r][c + 1], vs[r + 1][c + 1], vs[r + 1][c]], mat, smooth)

    def box(self, center, size, mat):
        cx, cy, cz = center
        sx, sy, sz = (s / 2 for s in size)
        ring = lambda z: [Vector((cx - sx, cy - sy, z)), Vector((cx + sx, cy - sy, z)), Vector((cx + sx, cy + sy, z)), Vector((cx - sx, cy + sy, z))]
        self.rings([ring(cz - sz), ring(cz + sz)], mat, smooth=False)

    def lathe(self, axis_pt, profile, mat, n=16, axis="y", cap_start=True, cap_end=True):
        """Revolve [(along, radius)] around a line through axis_pt along +y (or x / z)."""
        rings = []
        for t, r in profile:
            ring = []
            for i in range(n):
                a = 2 * math.pi * i / n
                c, s = math.cos(a) * r, math.sin(a) * r
                if axis == "y":
                    ring.append(axis_pt + Vector((s, t, c)))
                elif axis == "x":
                    ring.append(axis_pt + Vector((t, -s, c)))
                else:
                    ring.append(axis_pt + Vector((c, s, t)))
            rings.append(ring)
        self.rings(rings, mat, cap_start=cap_start, cap_end=cap_end)

    def to_object(self, name):
        me = bpy.data.meshes.new(name)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        self.bm.to_mesh(me)
        self.bm.free()
        for m in sorted(MATS, key=lambda k: MATS[k][0]):
            me.materials.append(material(m))
        me.set_sharp_from_angle(angle=math.radians(40))
        ob = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(ob)
        return ob


def material(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = MATS[name][1]
    bsdf.inputs["Roughness"].default_value = 0.5
    return m


# ---------------------------------------------------------------------------- airfoil surfaces (wings, tails, fins, pylons)

XS = [0.0, 0.025, 0.08, 0.2, 0.4, 0.65, 1.0]


def naca(x):
    return 5 * (0.2969 * math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4)


def section(le, chord, thick, tdir, cdir=Vector((0, -1, 0))):
    """Closed airfoil outline: leading edge point, chord length, thickness ratio, thickness and chord directions."""
    up = [le + cdir * (x * chord) + tdir * (naca(x) * thick * chord) for x in XS]
    lo = [le + cdir * (x * chord) - tdir * (naca(x) * thick * chord) for x in reversed(XS[1:-1])]
    return up + lo


def surface(b, secs, mat, mirror=True, smooth=True):
    """secs: [(le, chord, thick, tdir)] from root to tip. mirror: also the left side (x -> -x)."""
    b.rings([section(*s) for s in secs], mat, smooth=smooth)
    if mirror:
        flip = lambda v: Vector((-v.x, v.y, v.z))
        b.rings([list(reversed([flip(p) for p in section(*s)])) for s in secs], mat, smooth=smooth)


# ---------------------------------------------------------------------------- the classes

STYLE = {  # nose / tail-cone length (fractions of the length), wing and tail layout
    "heavy":     dict(tn=0.10, tc=0.70, wing_t=0.36, sweep=32, dih=6, root=0.20, taper=0.24, thick=0.13, winglet=0.0, gear=1.5),
    "quad":      dict(tn=0.10, tc=0.72, wing_t=0.37, sweep=37, dih=6, root=0.21, taper=0.24, thick=0.13, winglet=0.0, gear=1.6),
    "narrow":    dict(tn=0.11, tc=0.70, wing_t=0.37, sweep=25, dih=6, root=0.17, taper=0.26, thick=0.13, winglet=2.4, gear=1.1),
    "regional":  dict(tn=0.12, tc=0.70, wing_t=0.38, sweep=24, dih=5, root=0.16, taper=0.30, thick=0.13, winglet=1.8, gear=0.9),
    "rearjet":   dict(tn=0.12, tc=0.70, wing_t=0.44, sweep=24, dih=4, root=0.15, taper=0.30, thick=0.12, winglet=0.0, gear=0.8),
    "turboprop": dict(tn=0.10, tc=0.68, wing_t=0.36, sweep=2, dih=0, root=0.10, taper=0.55, thick=0.16, winglet=0.0, gear=0.9),
    "bizjet":    dict(tn=0.18, tc=0.58, wing_t=0.46, sweep=25, dih=4, root=0.16, taper=0.35, thick=0.12, winglet=1.0, gear=0.6),
    "ga":        dict(tn=0.14, tc=0.40, wing_t=0.28, sweep=0, dih=1.5, root=0.17, taper=0.85, thick=0.15, winglet=0.0, gear=0.55),
}
N_RING = 20


def fuselage_shape(k, st):
    """t (0 = nose .. 1 = tail end) -> (half width, half height, centre z offset)."""
    r = k["fusD"] / 2
    tn, tc, ga = st["tn"], st["tc"], k["cls"] == "ga"

    def f(t):
        if t <= tn:
            u = t / tn
            g = math.sqrt(max(0.0, 1 - (1 - u) ** 2))
            if ga:
                g = 0.55 + 0.45 * g                     # blunt cowling (the propeller sits in front)
            return r * g, r * g * (1.08 if ga else 1), -0.18 * r * (1 - u) ** 1.5
        if t <= tc:
            return r * (0.88 if ga else 1), r * (1.08 if ga else 1), 0.0
        s = (t - tc) / (1 - tc)
        shrink = 1 - 0.86 * s ** 1.05
        w0 = 0.88 if ga else 1
        return r * w0 * shrink, r * (1.08 if ga else 1) * (1 - 0.8 * s ** 1.15), r * 0.5 * s ** 1.4
    return f


def ring_at(f, t, L, zc, n=N_RING, a0=0.0, a1=2 * math.pi, push=0.0, closed=True):
    w, h, dz = f(t)
    y = L / 2 - t * L
    cnt = n if closed else n + 1
    pts = []
    for i in range(cnt):
        a = a0 + (a1 - a0) * i / n
        pts.append(Vector(((w + push) * math.sin(a), y, zc + dz + (h + push) * math.cos(a))))
    return pts


def surface_point(f, t, a, L, zc, push=0.0):
    w, h, dz = f(t)
    return Vector(((w + push) * math.sin(a), L / 2 - t * L, zc + dz + (h + push) * math.cos(a)))


def build_fixed_wing(name, k, st):
    L, S, r = k["len"], k["span"], k["fusD"] / 2
    zc = r + st["gear"]                                   # fuselage centre line height
    f = fuselage_shape(k, st)
    b = Builder()
    ts = [0.0, 0.01, 0.03, 0.06, st["tn"] * 0.75, st["tn"], 0.2, 0.4, st["tc"],
          st["tc"] + (1 - st["tc"]) * 0.3, st["tc"] + (1 - st["tc"]) * 0.6, st["tc"] + (1 - st["tc"]) * 0.85, 1.0]
    ts = sorted(set(round(t, 4) for t in ts if 0 < t <= 1))
    tip = Vector((0, L / 2, zc + f(0.0)[2]))
    b.rings([ring_at(f, t, L, zc) for t in ts], "body", pole_start=tip, cap_end=True)

    # windows: cockpit band at the nose, a cabin window line each side
    pz = max(0.015, r * 0.012)
    if k["cls"] == "ga":
        # windshield behind the engine cowling, then a side window each side
        cock = [[surface_point(f, 0.2 + 0.025 * i, -0.95 + 1.9 * j / 8, L, zc, pz) for j in range(9)] for i in range(4)]
        b.grid(cock, "window")
        for sgn in (-1, 1):
            pts = [[surface_point(f, 0.24 + 0.05 * i, sgn * (0.75 + 0.5 * j / 2), L, zc, pz) for j in range(3)] for i in range(4)]
            b.grid(pts if sgn > 0 else [list(reversed(row)) for row in pts], "window")
    else:
        cock = [[surface_point(f, st["tn"] * (0.5 + 0.12 * i), -0.95 + 1.9 * j / 8, L, zc, pz) for j in range(9)] for i in range(4)]
        b.grid(cock, "window")
    if k["cls"] != "ga":
        band = max(0.1, r * 0.06)
        a_mid = 1.22
        da = band / r
        t0, t1 = st["tn"] + 0.04, st["tc"] - 0.02
        for sgn in (-1, 1):
            pts = [[surface_point(f, t0 + (t1 - t0) * i / 10, sgn * (a_mid + da * j), L, zc, pz) for j in (0, 1)] for i in range(11)]
            b.grid(pts if sgn < 0 else [list(reversed(row)) for row in pts], "window")

    # wing
    semi = S / 2
    root_c, tip_c = L * st["root"], L * st["root"] * st["taper"]
    if k["cls"] == "ga":
        root_c = tip_c = 1.55
    high = k["wing"] == "high"
    wz = zc + (f(st["wing_t"])[1] * 0.92 if high else -r * 0.55)
    le_y = L / 2 - st["wing_t"] * L
    sw, dh = math.tan(math.radians(st["sweep"])), math.tan(math.radians(st["dih"]))
    up = Vector((0, 0, 1))
    span_w = semi - (st["winglet"] * 0.25 if st["winglet"] else 0)

    def wing_pt(x):
        return Vector((x, le_y - x * sw, wz + x * dh))

    def chord_at(x):
        return root_c + (tip_c - root_c) * min(1.0, x / semi)

    secs = [(wing_pt(0.0), root_c, st["thick"], up), (wing_pt(semi * 0.35), chord_at(semi * 0.35), st["thick"] * 0.85, up),
            (wing_pt(span_w), tip_c, st["thick"] * 0.7, up)]
    if st["winglet"]:
        h = st["winglet"]
        wl = wing_pt(span_w) + Vector((h * 0.25, -tip_c * 0.45, h))
        secs.append((wing_pt(span_w) + Vector((h * 0.12, -tip_c * 0.1, h * 0.35)), tip_c * 0.7, 0.09, Vector((-0.7, 0, 0.7)).normalized()))
        secs.append((wl, tip_c * 0.45, 0.08, Vector((-1, 0, 0.15)).normalized()))
    surface(b, secs, "body")
    tip_pt = secs[-1][0] + Vector((0, -secs[-1][1] * 0.4, 0))

    # wing struts (high-wing GA)
    if k["cls"] == "ga":
        for sgn in (-1, 1):
            a = Vector((sgn * r * 0.8, le_y - root_c * 0.4, zc - r * 0.6))
            c = Vector((sgn * semi * 0.55, le_y - root_c * 0.4, wz - 0.05))
            # a thin slanted strut from the fuselage to the wing
            surface(b, [(a + Vector((0, 0.12, 0)), 0.25, 0.25, Vector((0, 0, 1))), (c + Vector((0, 0.12, 0)), 0.25, 0.25, Vector((0, 0, 1)))],
                    "body", mirror=False, smooth=False)

    # horizontal tail
    fin_h = k["fusD"] * (1.2 if k["cls"] == "ga" else 1.6)
    fin_t = 0.78 if k["cls"] == "ga" else (0.73 if k["tail"] == "t" else 0.80)   # a T-tail sits further forward
    fin_le = Vector((0, L / 2 - fin_t * L, 0))
    fin_base_z = zc + f(fin_t)[2] + f(fin_t)[1] * 0.75
    fin_root = L * (0.15 if k["cls"] != "ga" else 0.16)
    fin_tip = fin_root * (0.38 if k["tail"] == "normal" else 0.7)
    fin_sw = math.tan(math.radians(30 if k["cls"] == "ga" else (33 if k["tail"] == "t" else 38)))
    side = Vector((1, 0, 0))
    fin_secs = [(Vector((0, fin_le.y, fin_base_z - 0.3)), fin_root, 0.12, side),
                (Vector((0, fin_le.y - fin_h * fin_sw, fin_base_z + fin_h)), fin_tip, 0.12, side)]
    hs_span = S * (0.34 if k["cls"] != "ga" else 0.32) / 2
    hs_root = L * (0.09 if k["cls"] != "ga" else 0.1)
    if k["tail"] == "t":
        hy = fin_secs[1][0].y - fin_tip * 0.15
        hz = fin_base_z + fin_h - 0.1
        hs_sw, hs_dh = math.tan(math.radians(28)), math.tan(math.radians(-2))
    else:
        hy = L / 2 - 0.86 * L
        hz = zc + f(0.88)[2]
        hs_sw, hs_dh = math.tan(math.radians(st["sweep"] + 5 if st["sweep"] > 5 else 0)), math.tan(math.radians(6 if st["sweep"] > 5 else 0))
    surface(b, [(Vector((0, hy, hz)), hs_root, 0.1, up), (Vector((hs_span, hy - hs_span * hs_sw, hz + hs_span * hs_dh)), hs_root * 0.4, 0.09, up)], "body")
    surface(b, fin_secs, "tail", mirror=False)

    # engines
    eng = k["engines"]
    if k["cls"] == "ga":
        nose = Vector((0, L / 2, zc + f(0.0)[2]))
        b.lathe(nose + Vector((0, -0.05, 0)), [(0.0, 0.25), (0.25, 0.12), (0.4, 0.0)], "engine", n=12, cap_start=True, cap_end=False)
        b.lathe(nose + Vector((0, 0.12, 0)), [(0, 0.95), (0.03, 0.95)], "rotor", n=24)
        prop_y = None
    elif k.get("rear"):
        e_r, e_l = r * 0.42, L * 0.13
        t_e = 0.74
        for sgn in (-1, 1):
            c = Vector((sgn * (f(t_e)[0] + e_r * 1.25), L / 2 - t_e * L + e_l / 2, zc + f(t_e)[2] + r * 0.3))
            nacelle(b, c, e_r, e_l)
            surface(b, [(Vector((sgn * f(t_e)[0] * 0.8, c.y - e_l * 0.25, c.z)), e_l * 0.5, 0.12, up),
                        (Vector((c.x - sgn * e_r * 0.8, c.y - e_l * 0.3, c.z)), e_l * 0.45, 0.12, up)], "engine", mirror=False, smooth=False)
    else:
        e_r = r * (0.55 if k["cls"] in ("heavy", "quad") else 0.45) if not k["prop"] else r * 0.33
        e_l = L * 0.12 if not k["prop"] else L * 0.17
        xs = [0.36, 0.66] if eng == 4 else [0.40 if k["prop"] else 0.34]
        for fx in xs:
            x = semi * fx
            wp = wing_pt(x)
            for sgn in (-1, 1):
                if k["prop"]:
                    c = Vector((sgn * x, wp.y + e_l * 0.45, wp.z - e_r * 0.15))
                    nacelle(b, c, e_r, e_l, prop=True)
                    hub = Vector((c.x, c.y + e_l / 2, c.z))
                    b.lathe(hub, [(0, e_r * 0.55), (e_r * 0.6, 0.0)], "engine", n=12, cap_start=False, cap_end=False)
                    b.lathe(hub + Vector((0, 0.1, 0)), [(0, S * 0.075), (0.03, S * 0.075)], "rotor", n=24)
                else:
                    c = Vector((sgn * x, wp.y + e_l * 0.35, wp.z - e_r * 1.2))
                    nacelle(b, c, e_r, e_l)
                    surface(b, [(Vector((sgn * x, c.y - e_l * 0.05, wp.z - 0.1)), e_l * 0.75, 0.1, Vector((1, 0, 0))),
                                (Vector((sgn * x, c.y - e_l * 0.05, c.z + e_r * 0.6)), e_l * 0.7, 0.1, Vector((1, 0, 0)))],
                            "engine", mirror=False, smooth=False)

    # gear: nose wheel, main wheels on struts
    wr = max(0.18, min(0.65, st["gear"] * 0.42))
    nose_y = L / 2 - L * (0.09 if k["cls"] != "ga" else 0.12)
    main_y = le_y - root_c * (0.62 if k["cls"] != "ga" else 0.9)
    main_x = max(r * 0.9, S * 0.08) if k["cls"] not in ("ga", "bizjet") else r * 1.3
    bottom = zc - r
    for (x, y, pair) in [(0, nose_y, 0.28)] + [(sgn * main_x, main_y, 0.45) for sgn in (-1, 1)]:
        top = wz - 0.2 if (x and k["wing"] == "low") else bottom + 0.3
        b.box((x, y, (wr + top) / 2), (0.14 + wr * 0.15, 0.18, max(0.05, top - wr)), "gear")
        for dx in (-pair, pair):
            b.lathe(Vector((x + dx * (wr * 0.6), y, wr)), [(-wr * 0.2, wr * 0.92), (-wr * 0.2, wr), (wr * 0.2, wr), (wr * 0.2, wr * 0.92)],
                    "gear", n=12, axis="x")
        if k["cls"] in ("heavy", "quad") and x:
            for dy in (-wr * 2.3, wr * 2.3):
                for dx in (-pair, pair):
                    b.lathe(Vector((x + dx * (wr * 0.6), y + dy, wr)), [(-wr * 0.2, wr), (wr * 0.2, wr)], "gear", n=12, axis="x")

    ob = b.to_object(name)
    lights = {
        "light_right": tip_pt,
        "light_left": Vector((-tip_pt.x, tip_pt.y, tip_pt.z)),
        "light_tail": Vector((0, L / 2 - L * 0.995, zc + f(1.0)[2])),
        "light_beacon": Vector((0, L / 2 - L * 0.45, zc + f(0.45)[2] + f(0.45)[1] + 0.12)),
        "light_landing": Vector((0, nose_y + 0.3, max(0.3, bottom - 0.1))),
    }
    return ob, lights


def nacelle(b, c, e_r, e_l, prop=False):
    """Engine nacelle along y, centre c (front at c.y + e_l/2). Turbofan: open-looking dark intake, exhaust cone."""
    front = c.y + e_l / 2
    if prop:
        prof = [(0, 0.55), (e_l * 0.08, 0.92), (e_l * 0.3, 1.0), (e_l * 0.75, 0.85), (e_l, 0.3)]
        b.lathe(Vector((c.x, front, c.z)), [(-t, rr * e_r) for t, rr in prof], "engine", n=14, cap_start=True, cap_end=True)
        return
    prof = [(0, 0.9), (e_l * 0.04, 1.0), (e_l * 0.4, 1.03), (e_l * 0.8, 0.9), (e_l, 0.72)]
    b.lathe(Vector((c.x, front, c.z)), [(-t, rr * e_r) for t, rr in prof], "engine", n=18, cap_start=False, cap_end=False)
    b.lathe(Vector((c.x, front - e_l * 0.03, c.z)), [(0, e_r * 0.88), (-0.01, e_r * 0.88)], "window", n=18, cap_start=True, cap_end=False)
    b.lathe(Vector((c.x, front - e_l, c.z)), [(0, e_r * 0.72), (-e_l * 0.05, e_r * 0.72), (-e_l * 0.22, 0.0)], "engine", n=18, cap_start=False, cap_end=False)


def build_heli(name, k):
    L, S, r = k["len"], k["span"], k["fusD"] / 2
    zc = r + 0.55
    b = Builder()
    # cabin pod (front 45%), then a tapering boom
    pod = []
    for t, w, h, dz in [(0.02, 0.35, 0.45, -0.25), (0.08, 0.75, 0.85, -0.1), (0.18, 0.98, 1.0, 0), (0.3, 1.0, 1.0, 0.02),
                        (0.4, 0.85, 0.85, 0.1), (0.47, 0.42, 0.42, 0.3)]:
        y = L / 2 - t * L
        pod.append([Vector((r * w * math.sin(a), y, zc + r * dz + r * h * math.cos(a))) for a in [2 * math.pi * i / 16 for i in range(16)]])
    b.rings(pod, "body", pole_start=Vector((0, L / 2, zc - r * 0.35)), cap_end=True)
    boom0 = Vector((0, L / 2 - 0.45 * L, zc + r * 0.3))
    b.lathe(boom0, [(0, r * 0.32), (-L * 0.5, r * 0.12)], "body", n=10)
    canopy = [[Vector((r * 1.01 * math.sin(a), L / 2 - t * L, zc + r * 1.01 * math.cos(a) - 0.05)) for a in [-1.0 + 2.0 * j / 8 for j in range(9)]]
              for t in (0.06, 0.11, 0.16, 0.2)]
    b.grid(canopy, "window")
    side = Vector((1, 0, 0))
    surface(b, [(Vector((0, L / 2 - 0.9 * L, zc + r * 0.25)), L * 0.09, 0.12, side), (Vector((0, L / 2 - 0.97 * L, zc + r * 1.5)), L * 0.05, 0.12, side)],
            "tail", mirror=False)
    surface(b, [(Vector((0, L / 2 - 0.88 * L, zc + r * 0.25)), L * 0.05, 0.1, Vector((0, 0, 1))),
                (Vector((r * 0.9, L / 2 - 0.89 * L, zc + r * 0.25)), L * 0.04, 0.1, Vector((0, 0, 1)))], "body")
    # mast, main rotor disc, tail rotor disc
    mast = Vector((0, L / 2 - 0.27 * L, zc + r * 0.95))
    b.lathe(mast, [(0, 0.15), (0.45, 0.12)], "engine", n=8, axis="z")
    b.lathe(mast + Vector((0, 0, 0.45)), [(0, S / 2), (0.04, S / 2)], "rotor", n=32, axis="z")
    b.lathe(Vector((r * 0.25, L / 2 - 0.95 * L, zc + r * 0.9)), [(0, 1.1), (0.04, 1.1)], "rotor", n=20, axis="x")
    # skids
    for sgn in (-1, 1):
        b.lathe(Vector((sgn * r * 0.95, L / 2 - 0.05 * L, 0.06)), [(0, 0.06), (-L * 0.42, 0.06)], "gear", n=6)
        for t in (0.12, 0.34):
            y = L / 2 - t * L
            b.box((sgn * r * 0.8, y, (zc - r * 0.8) / 2 + 0.05), (0.07, 0.1, zc - r * 0.8), "gear")
    ob = b.to_object(name)
    lights = {
        "light_right": Vector((r * 0.9, L / 2 - 0.88 * L, zc + r * 0.3)), "light_left": Vector((-r * 0.9, L / 2 - 0.88 * L, zc + r * 0.3)),
        "light_tail": Vector((0, L / 2 - 0.98 * L, zc + r * 0.5)), "light_beacon": Vector((0, L / 2 - 0.4 * L, zc + r * 1.0)),
        "light_landing": Vector((0, L / 2 - 0.08 * L, zc - r * 0.7)),
    }
    return ob, lights


# ---------------------------------------------------------------------------- export

def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def export(cls, k):
    clear()
    k = dict(k, cls=cls)
    ob, lights = build_heli("aircraft-" + cls, k) if cls == "heli" else build_fixed_wing("aircraft-" + cls, k, STYLE[cls])
    for nm, p in lights.items():
        e = bpy.data.objects.new(nm, None)
        e.location = p
        bpy.context.collection.objects.link(e)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, "aircraft-" + cls + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_texcoords=False,
                              export_materials="EXPORT", export_extras=False, export_animations=False)
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    print("model %-10s %6d triangles  %6d bytes  %s" % (cls, tris, os.path.getsize(path), path))


if __name__ == "__main__":
    classes = read_classes()
    for cls, k in classes.items():
        export(cls, k)
