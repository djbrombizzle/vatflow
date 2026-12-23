"""
VATFLOW Cab View - detailed aircraft models by type, built by script in Blender.

Each type in scripts/blender/aircraft-types.json (dimensions from manufacturers' airport planning documents and
published figures) is built from its own numbers: double-bubble fuselage with the type's nose and tail lines, belly
fairing, windscreen panes, cabin windows and door outlines on the skin, kinked wing with an airfoil section, flap track
fairings, the type's winglets, tailplane, fin with dorsal fillet, engines (inlet, fan, spinner, core nozzle, chevrons,
pylon) or propellers, bogie landing gear, antennas and the APU exhaust. Generic paint only: no airline liveries or
makers' markings (the page paints the fin in the airline's colour).

Run (Blender 4.2 or newer):
  blender --background --factory-startup --python scripts/blender/build-type-models.py -- [out_dir] [TYPE ...]
out_dir defaults to data/models/types. Writes <TYPE>.glb (Draco compressed) and index.json (type code -> file).

The page (shared/cab-view-3d.js) relies on: meters; Blender +Y = nose, +X = right wing, Z up (exported as the page's
nose -z, y up); wheels on z = 0; materials named by part (body, tail, engine, metal, dark, window, seam, gear, prop);
empties light_left, light_right, light_tail, light_beacon, light_landing.
"""
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0]) if argv else os.path.join(REPO, "data", "models", "types")
ONLY = set(a.upper() for a in argv[1:])

MATS = {  # part: (index, viewing colour, roughness, metallic) - the page swaps in its own materials by name
    "body": (0, (0.93, 0.94, 0.95, 1), 0.35, 0.0), "tail": (1, (0.1, 0.25, 0.55, 1), 0.35, 0.0),
    "engine": (2, (0.82, 0.83, 0.85, 1), 0.35, 0.1), "metal": (3, (0.7, 0.71, 0.73, 1), 0.3, 0.9),
    "dark": (4, (0.03, 0.03, 0.035, 1), 0.6, 0.0), "window": (5, (0.02, 0.03, 0.05, 1), 0.1, 0.0),
    "seam": (6, (0.55, 0.57, 0.6, 1), 0.5, 0.0), "gear": (7, (0.45, 0.46, 0.48, 1), 0.5, 0.4),
    "prop": (8, (0.06, 0.06, 0.07, 1), 0.5, 0.0),
}
SMOOTH_ANGLE = math.radians(38)


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def bump(s, a, b, ramp):
    """1 inside [a, b], easing to 0 over ramp outside."""
    if s < a:
        return smooth(1 - (a - s) / ramp) if ramp > 0 else 0.0
    if s > b:
        return smooth(1 - (s - b) / ramp) if ramp > 0 else 0.0
    return 1.0


# ---------------------------------------------------------------------------- mesh builder

class Builder:
    def __init__(self):
        self.bm = bmesh.new()

    def v(self, p):
        return self.bm.verts.new(p)

    def face(self, vs, mat, smooth_=True):
        if len(set(vs)) < 3:
            return None
        try:
            f = self.bm.faces.new(vs)
        except ValueError:
            return None
        f.material_index = MATS[mat][0]
        f.smooth = smooth_
        return f

    def loft(self, rings, mat, closed=True, cap0=True, cap1=True, pole0=None, pole1=None, smooth_=True):
        vs = [[self.v(p) for p in r] for r in rings]
        n = len(rings[0])
        m = n if closed else n - 1
        for a, b in zip(vs, vs[1:]):
            for i in range(m):
                j = (i + 1) % n
                self.face([a[i], a[j], b[j], b[i]], mat, smooth_)
        if closed:
            if pole0 is not None:
                p = self.v(pole0)
                for i in range(n):
                    self.face([p, vs[0][(i + 1) % n], vs[0][i]], mat, smooth_)
            elif cap0:
                self.face(list(reversed(vs[0])), mat, False)
            if pole1 is not None:
                p = self.v(pole1)
                for i in range(n):
                    self.face([vs[-1][i], vs[-1][(i + 1) % n], p], mat, smooth_)
            elif cap1:
                self.face(vs[-1], mat, False)
        return vs

    def ngon(self, pts, mat, smooth_=False):
        return self.face([self.v(p) for p in pts], mat, smooth_)

    def strip(self, a, b, mat, closed=True, smooth_=False):
        """Quad strip between two point loops (a frame / outline)."""
        va, vb = [self.v(p) for p in a], [self.v(p) for p in b]
        n = len(a)
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            self.face([va[i], va[j], vb[j], vb[i]], mat, smooth_)

    def lathe(self, origin, axis, profile, mat, n=24, cap0=True, cap1=True, squash=None, smooth_=True, phase=0.0):
        """Revolve [(along, radius)] around origin + axis * along. squash(angle) -> (sx, sz) scales the ring."""
        axis = axis.normalized()
        up = Vector((0, 0, 1)) if abs(axis.z) < 0.9 else Vector((0, 1, 0))
        u = axis.cross(up).normalized()
        w = u.cross(axis).normalized()
        rings = []
        for t, r in profile:
            ring = []
            for i in range(n):
                a = phase + 2 * math.pi * i / n
                cu, cw = math.cos(a), math.sin(a)
                sx, sz = squash(a) if squash else (1, 1)
                ring.append(origin + axis * t + u * (cu * r * sx) + w * (cw * r * sz))
            rings.append(ring)
        return self.loft(rings, mat, cap0=cap0, cap1=cap1, smooth_=smooth_)

    def box(self, c, size, mat):
        cx, cy, cz = c
        sx, sy, sz = (s / 2 for s in size)
        r = lambda z: [Vector((cx - sx, cy - sy, z)), Vector((cx + sx, cy - sy, z)), Vector((cx + sx, cy + sy, z)), Vector((cx - sx, cy + sy, z))]
        self.loft([r(cz - sz), r(cz + sz)], mat, smooth_=False)

    def cyl(self, a, b, r, mat, n=10):
        d = b - a
        self.lathe(a, d, [(0, r), (d.length, r)], mat, n=n, smooth_=True)

    def finish(self, name):
        me = bpy.data.meshes.new(name)
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=0.0005)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        self.bm.to_mesh(me)
        self.bm.free()
        for m in sorted(MATS, key=lambda k: MATS[k][0]):
            me.materials.append(material(m))
        me.set_sharp_from_angle(angle=SMOOTH_ANGLE)
        ob = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(ob)
        return ob


def material(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    _, col, rough, metal = MATS[name]
    b.inputs["Base Color"].default_value = col
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    return m


# ---------------------------------------------------------------------------- airfoils and lifting surfaces

def airfoil(n=14, thick=0.12, camber=0.02, sharp=True):
    """Supercritical-ish section: [(x 0..1, z)] around from the trailing edge over the top and back under."""
    xs = [0.5 * (1 - math.cos(math.pi * i / n)) for i in range(n + 1)]   # cosine spacing: fine at the nose
    def yt(x):
        return 5 * thick * (0.2969 * math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - (0.1036 if sharp else 0.1015) * x ** 4)
    def yc(x):
        return camber * (4 * x * (1 - x)) * (0.6 + 0.8 * x)                # aft-loaded camber
    up = [(x, yc(x) + yt(x)) for x in reversed(xs)]
    lo = [(x, yc(x) - yt(x)) for x in xs[1:-1]]
    return up + lo


def section(le, chord, thick, tdir, cdir=Vector((0, -1, 0)), camber=0.02, n=14):
    return [le + cdir * (x * chord) + tdir * (z * chord) for x, z in airfoil(n, thick, camber)]


def surface(b, secs, mat, mirror=True, n=14):
    """secs: [(le, chord, thick, tdir[, camber])] root -> tip."""
    def rings(flip):
        out = []
        for s in secs:
            le, ch, th, td = s[:4]
            cam = s[4] if len(s) > 4 else 0.02
            r = section(le, ch, th, td, camber=cam, n=n)
            if flip:
                r = list(reversed([Vector((-p.x, p.y, p.z)) for p in r]))
            out.append(r)
        return out
    b.loft(rings(False), mat)
    if mirror:
        b.loft(rings(True), mat)


def roll_dir(deg, side=1):
    """Thickness direction for a section rolled deg from flat (0 = horizontal surface, 90 = vertical), on side +-1."""
    a = math.radians(deg)
    return Vector((-side * math.sin(a), 0, math.cos(a)))


# ---------------------------------------------------------------------------- the fuselage

class Fuselage:
    """Shape of a fuselage from its spec. s = metres from the nose tip; y = L/2 - s in model space."""

    def __init__(self, T):
        f = T["fus"]
        self.L = T["len"]
        self.W = f["w"] / 2
        self.H = f["h"]
        self.Ln = f["nose"]
        self.Lt = f["tail"]                           # length of the belly's upsweep at the tail
        self.LtTop = f.get("tailTop", self.Lt * 0.55)   # length over which the top line comes down
        self.tip = f.get("tipZ", 0.36)               # nose tip height, as a fraction of the height from the bottom
        self.ptop = f.get("noseTop", 0.55)            # nose top line exponent (smaller = blunter windscreen hump)
        self.pbot = f.get("noseBot", 0.6)
        self.pw = f.get("noseW", 0.5)
        self.tailTop = f.get("tailTopZ", 0.25)        # tail tip top / bottom, fractions of H above the centre line
        self.tailBot = f.get("tailBotZ", 0.12)
        self.tailW = f.get("tailW", 0.06)             # tail tip half width, fraction of W
        self.blade = f.get("blade", False)            # 777 style vertical blade at the tail end
        self.zw = f.get("maxW", 0.47)                 # height of the widest point, fraction of H from the bottom
        self.e = f.get("ex", 2.1)                     # superellipse exponent (2 = ellipse)
        self.fair = T.get("fairing")                  # belly fairing [start s, end s, depth m, widen m]
        self.deck = T.get("deck")                     # upper deck / hump {start, end, h, w}
        self.z0 = 0.0
        self.Lb = f.get("len", self.L)                # body length (the tail surfaces can reach further: the overall length)
        # outline traced from the maker's drawing: nose [s/H, top, bottom, width] and tail [d/H from the end, ...],
        # top / bottom as fractions of H from the bottom, width as a fraction of W (scripts/blender/aircraft-types.json "profiles")
        self.prof = T.get("_profile")
        if self.prof:
            self.pn, self.pt = self.prof["nose"], self.prof["tail"]
            self.Ln = self.pn[-1][0] * self.H
            self.Lt = self.pt[-1][0] * self.H
            self.deckW = f.get("deckW", 0.62)
            self.blade = False

    @staticmethod
    def _interp(tab, u):
        if u <= tab[0][0]:
            return tab[0]
        for a, b in zip(tab, tab[1:]):
            if u <= b[0]:
                t = (u - a[0]) / max(1e-9, b[0] - a[0])
                return [lerp(a[i], b[i], t) for i in range(4)]
        return tab[-1]

    def frame(self, s):
        """-> (half width, top z, bottom z, z of widest point) at s."""
        H, W, L = self.H, self.W, self.L
        zb, zt = -H / 2, H / 2
        if self.prof:
            top, bot, w = zt, zb, W
            if s <= self.Ln:
                r = self._interp(self.pn, s / H)
                top, bot, w = zb + r[1] * H, zb + r[2] * H, W * r[3]
                u0 = 0.06 * H                         # round the very tip off (the trace starts a little behind it)
                if s < u0:
                    k = math.sqrt(max(0.0, s / u0))
                    r0 = self._interp(self.pn, u0 / H)
                    mid_ = zb + (r0[1] + r0[2]) / 2 * H
                    top, bot = mid_ + (zb + r0[1] * H - mid_) * k, mid_ - (mid_ - zb - r0[2] * H) * k
                    w = W * r0[3] * k
            d = self.Lb - s
            if d <= self.Lt:
                r = self._interp(self.pt, max(0.0, d) / H)
                top, bot, w = min(top, zb + r[1] * H), max(bot, zb + r[2] * H), min(w, W * r[3])
            zm = bot + (min(top, zt) - bot) * self.zw
            if self.fair:
                a, b_, depth, widen = self.fair
                k = bump(s, a, b_, (b_ - a) * 0.35)
                bot -= depth * k
                w += widen * k
            return w, top + self.z0, bot + self.z0, zm + self.z0
        if s <= self.Ln:
            u = max(0.0, s / self.Ln)
            g = lambda p: (1 - (1 - u) ** 2) ** p
            tipz = zb + self.tip * H
            top = tipz + (zt - tipz) * g(self.ptop)
            bot = tipz - (tipz - zb) * g(self.pbot)
            w = W * g(self.pw)
        elif s >= L - self.Lt:
            v = min(1.0, (s - (L - self.Lt)) / self.Lt)
            vt = max(0.0, (s - (L - self.LtTop)) / self.LtTop)
            top = zt - (zt - self.tailTop * H) * vt ** 1.5
            bot = zb + (self.tailBot * H - zb) * v ** 1.3
            w = W * (1 - (1 - self.tailW) * v ** 1.2)
            if self.blade:
                w = W * (1 - (1 - self.tailW * 0.5) * v ** 1.05)
        else:
            top, bot, w = zt, zb, W
        zm = bot + (top - bot) * self.zw
        if self.fair:
            a, b_, depth, widen = self.fair
            k = bump(s, a, b_, (b_ - a) * 0.35)
            bot -= depth * k
            w += widen * k
        if self.deck:
            d = self.deck
            k = bump(s, d["start"], d["end"], d.get("ramp", 4.0))
            top += d["h"] * k
        return w, top + self.z0, bot + self.z0, zm + self.z0

    def point(self, s, a, push=0.0):
        """Surface point at s, angle a from the top (clockwise seen from behind: +a = right side)."""
        w, top, bot, zm = self.frame(s)
        c, sn = math.cos(a), math.sin(a)
        e = 2.0 / self.e
        hz = (top - zm) if c >= 0 else (zm - bot)
        x = math.copysign(abs(sn) ** e, sn) * w
        z = zm + math.copysign(abs(c) ** e, c) * hz
        if self.prof and c > 0 and top > self.H / 2 + 0.1:
            # an upper deck (747): narrower than the main deck below it
            zt = self.H / 2 + self.z0
            k = smooth((top - zt) / (0.25 * self.H))
            x *= 1 - k * (1 - self.deckW) * smooth((z - (zt - 0.3 * self.H)) / (0.35 * self.H))
        if self.deck and c > 0:
            d = self.deck
            k = bump(s, d["start"], d["end"], d.get("ramp", 4.0))
            if k > 0:                                  # the upper deck is narrower than the main deck
                x *= 1 - k * (1 - d.get("w", 0.7)) * smooth((z - (zm + 0.25 * (top - zm))) / (0.6 * (top - zm) + 1e-6))
        if push:
            # push out along the (approximate) normal
            nx, nz = x / max(w, 1e-6), (z - zm) / max(hz, 1e-6)
            ln = math.hypot(nx, nz) or 1
            x += push * nx / ln
            z += push * nz / ln
        return Vector((x, self.L / 2 - s, z))

    def angle_at(self, s, z, side=1):
        """Angle on side +-1 where the surface at s is at height z (bisection)."""
        lo, hi = 0.0, math.pi
        for _ in range(30):
            mid = (lo + hi) / 2
            if self.point(s, mid).z > z:
                lo = mid
            else:
                hi = mid
        return side * (lo + hi) / 2

    def on(self, s, z, side, push):
        return self.point(s, self.angle_at(s, z, side), push)

    def build(self, b, stations=70, n=56):
        L = self.L
        if self.prof:
            Lb = self.Lb
            ss = [self.Ln * (1 - math.cos(math.pi / 2 * i / 30)) for i in range(1, 31)]
            ss += [lerp(self.Ln, Lb - self.Lt, i / 14) for i in range(1, 14)]
            ss += [Lb - self.Lt * (1 - i / 26) for i in range(0, 27)]
            if self.fair:
                ss += [lerp(self.fair[0] - 2, self.fair[1] + 2, i / 12) for i in range(13)]
            ss = sorted(set(round(v, 3) for v in ss if 0.01 < v <= Lb))
            rings = [[self.point(v, 2 * math.pi * i / n) for i in range(n)] for v in ss]
            r0 = self._interp(self.pn, 0.06)
            tip = Vector((0, L / 2, -self.H / 2 + (r0[1] + r0[2]) / 2 * self.H + self.z0))
            b.loft(rings, "body", pole0=tip, cap1=True)
            return
        # stations: denser at the nose and tail
        ss = [self.Ln * (1 - math.cos(math.pi / 2 * i / 18)) for i in range(1, 19)]
        mid0, mid1 = self.Ln, L - self.Lt
        ss += [lerp(mid0, mid1, i / 16) for i in range(1, 16)]
        ss += [mid1 + self.Lt * i / 20 for i in range(0, 21)]
        if self.fair:
            ss += [lerp(self.fair[0] - 2, self.fair[1] + 2, i / 10) for i in range(11)]
        if self.deck:
            d = self.deck
            ss += [lerp(d["start"] - d.get("ramp", 4), d["end"] + d.get("ramp", 4), i / 16) for i in range(17)]
        ss = sorted(set(round(s, 3) for s in ss if 0.01 < s <= L))
        rings = [[self.point(s, 2 * math.pi * i / n) for i in range(n)] for s in ss]
        tip = self.point(0.0, 0.0)
        if self.blade:
            b.loft(rings, "body", pole0=tip, cap1=True)
        else:
            b.loft(rings, "body", pole0=tip, pole1=Vector((0, L / 2 - L - 0.05, self.frame(L)[3])))


# ---------------------------------------------------------------------------- skin details: windows, doors, windscreen

def rounded_rect(cs, cz, w, h, r, n=3):
    """Rounded rectangle in (s, z) around (cs, cz): list of (s, z), counter-clockwise."""
    r = min(r, w / 2, h / 2)
    pts = []
    for (sx, sz, a0) in [(cs + w / 2 - r, cz + h / 2 - r, 0), (cs - w / 2 + r, cz + h / 2 - r, 90), (cs - w / 2 + r, cz - h / 2 + r, 180), (cs + w / 2 - r, cz - h / 2 + r, 270)]:
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((sx + r * math.cos(a), sz + r * math.sin(a)))
    return pts


def skin_patch(b, F, poly, side, mat, push):
    pts = [F.on(s, z, side, push) for s, z in poly]
    if side < 0:
        pts.reverse()
    b.ngon(pts, mat)


def skin_frame(b, F, outer, inner, side, mat, push):
    a = [F.on(s, z, side, push) for s, z in outer]
    c = [F.on(s, z, side, push) for s, z in inner]
    if side < 0:
        a.reverse()
        c.reverse()
    b.strip(a, c, mat)


def cabin_windows(b, F, T):
    w = T["windows"]
    zf = F.frame(F.L / 2)[2] + w.get("z", 0.58) * F.H      # window line height
    ww, wh = w.get("w", 0.25), w.get("h", 0.36)
    groups = w.get("groups") or [[w["first"], w["last"], w["n"]]]
    skip = [(d["s"] - d.get("w", 1.0) / 2 - 0.12, d["s"] + d.get("w", 1.0) / 2 + 0.12) for d in T.get("doors", [])]
    for side in (-1, 1):
        for first, last, n in groups:
            for i in range(int(n)):
                s = first + (last - first) * i / max(1, n - 1)
                if any(a < s < c for a, c in skip):
                    continue
                skin_patch(b, F, rounded_rect(s, zf, ww, wh, ww * 0.34, 3), side, "window", 0.012)
    w2 = T.get("windows2")                      # a second full-length row (A380 upper deck)
    if w2:
        z2 = F.frame(F.L / 2)[2] + w2["z"] * F.H
        for side in (-1, 1):
            for first, last, n in groups:
                for i in range(int(n)):
                    s = first + (last - first) * i / max(1, n - 1) + 0.6
                    skin_patch(b, F, rounded_rect(s, z2, ww, wh, ww * 0.45, 2), side, "window", 0.012)
    up = T.get("upperWindows")
    if up:
        zu = F.frame(up["first"])[1] - up.get("below", 0.9)
        for side in (-1, 1):
            for i in range(int(up["n"])):
                s = up["first"] + (up["last"] - up["first"]) * i / max(1, up["n"] - 1)
                skin_patch(b, F, rounded_rect(s, zu, ww, wh, ww * 0.45, 2), side, "window", 0.012)


def doors(b, F, T):
    """Door outlines (thin seams) with a small window in each passenger door; emergency exits without."""
    zfloor = F.frame(F.L / 2)[2] + T["windows"].get("floor", 0.33) * F.H
    for d in T.get("doors", []):
        w, h = d.get("w", 0.86), d.get("h", 1.85)
        zc = d.get("z", zfloor + h / 2) if "zf" not in d else F.frame(d["s"])[2] + d["zf"] * F.H
        sides = d.get("sides", [-1, 1])
        for side in sides:
            o = rounded_rect(d["s"], zc, w, h, 0.12, 3)
            i = rounded_rect(d["s"], zc, w - 0.07, h - 0.07, 0.09, 3)
            skin_frame(b, F, o, i, side, "seam", 0.01)
            if d.get("window", True) and h > 1.4:
                skin_patch(b, F, rounded_rect(d["s"], zc + h * 0.22, 0.2, 0.26, 0.09, 2), side, "window", 0.013)
    for d in T.get("cargo", []):
        w, h = d.get("w", 1.4), d.get("h", 1.1)
        zc = F.frame(d["s"])[2] + h / 2 + 0.35
        for side in d.get("sides", [1]):
            o = rounded_rect(d["s"], zc, w, h, 0.1, 2)
            i = rounded_rect(d["s"], zc, w - 0.06, h - 0.06, 0.08, 2)
            skin_frame(b, F, o, i, side, "seam", 0.01)


# Cockpit windows, measured off the 737-800 airport planning drawing: corners (metres aft, metres up) from the anchor, where
# the nose's top line is ANCHOR_DROP below the crown (on the 737 the kink where the radome meets the windscreen). Cockpits are
# about the same size on every airliner, so the same pattern fits each nose; variants for the Airbus, 787 and A350 layouts.
ANCHOR_DROP = 1.55
PANES = {
    "boeing": [[(0.0, 0.0), (0.83, 0.73), (0.94, 0.49), (0.79, -0.17)],            # front pane: centre bottom, centre top, outer top, outer bottom
               [(0.85, -0.15), (0.83, 0.34), (1.32, 0.34), (1.54, 0.16)],          # side window (the sliding one)
               [(1.60, 0.19), (1.41, 0.37), (1.99, 0.37), (1.99, 0.30)]],          # aft side window
    "airbus": [[(0.0, 0.0), (0.80, 0.74), (0.97, 0.50), (0.84, 0.02)],
               [(0.92, 0.02), (0.90, 0.46), (1.42, 0.46), (1.48, 0.02)],
               [(1.56, 0.02), (1.54, 0.42), (2.02, 0.40), (1.98, 0.06)]],
    "b787":   [[(0.0, 0.0), (0.95, 0.78), (1.25, 0.47), (1.05, 0.05)],
               [(1.14, 0.05), (1.33, 0.47), (2.05, 0.40), (1.95, 0.10)]],
    "a350":   [[(0.0, -0.05), (0.80, 0.74), (0.99, 0.48), (0.86, -0.05)],
               [(0.94, -0.05), (0.92, 0.46), (1.44, 0.44), (1.50, -0.02)],
               [(1.58, -0.02), (1.56, 0.40), (2.00, 0.36), (1.97, 0.04)]],
}
PANES["mdd"] = PANES["boeing"]
PANES["regional"] = PANES["airbus"]
PANES["turboprop"] = PANES["boeing"]


def windscreen(b, F, T):
    c = T.get("windscreen", {})
    panes = PANES.get(c.get("style", "boeing"), PANES["boeing"])
    k = c.get("scale", 1.0)
    # the anchor: first point where the top line comes within ANCHOR_DROP of the crown
    crown = max(F.frame(v * F.Ln / 60)[1] for v in range(61))
    drop = c.get("drop", ANCHOR_DROP) * (1 + (k - 1) * 0.5)
    sa = 0.0
    while sa < F.Ln and F.frame(sa)[1] < crown - drop:
        sa += 0.01
    za = F.frame(sa)[1]
    sa += c.get("shift", 0.0)
    amin = 0.03

    def place(sv, zv, side, push):
        a = max(amin, abs(F.angle_at(sv, zv, 1)))
        return F.point(sv, side * a, push)

    for quad in panes:
        q = [(sa + ds * k, za + dz * k) for ds, dz in quad]
        for side in (-1, 1):
            grid = []
            for j in range(5):
                v = j / 4
                l0 = (lerp(q[0][0], q[1][0], v), lerp(q[0][1], q[1][1], v))       # edge 0-1 (front edge)
                l1 = (lerp(q[3][0], q[2][0], v), lerp(q[3][1], q[2][1], v))       # edge 3-2 (aft edge)
                row = [place(lerp(l0[0], l1[0], i / 4), lerp(l0[1], l1[1], i / 4), side, 0.014) for i in range(5)]
                grid.append(row if side > 0 else list(reversed(row)))
            vs = [[b.v(p) for p in r] for r in grid]
            for j in range(4):
                for i in range(4):
                    b.face([vs[j][i], vs[j][i + 1], vs[j + 1][i + 1], vs[j + 1][i]], "window", False)
            outer = [g for g in grid[0]] + [r[-1] for r in grid[1:]] + list(reversed(grid[-1][:-1])) + [r[0] for r in reversed(grid[1:-1])]
            ctr = sum(outer, Vector()) / len(outer)
            ring_o = [p + (p - ctr).normalized() * 0.04 for p in outer]
            b.strip(ring_o, outer, "seam")


# ---------------------------------------------------------------------------- wings, winglets, tails

class Wing:
    def __init__(self, T, F):
        w = T["wing"]
        self.T, self.F = T, F
        self.semi = T["span"] / 2
        self.W = F.W
        self.s_le = w["le"]                         # root leading edge at the fuselage side, metres from the nose
        self.cr, self.ct = w["root"], w["tip"]
        self.ck = w.get("kinkChord")
        self.kf = w.get("kink", 0.0)                # kink span fraction (0 = straight trailing edge)
        sw = math.radians(w["sweep"])
        b_exp = self.semi - self.W
        # leading edge sweep from the quarter-chord sweep
        self.tan_le = math.tan(sw) + (self.cr - self.ct) / (4 * b_exp)
        self.dih = math.tan(math.radians(w.get("dihedral", 5)))
        self.high = w.get("pos", "low") == "high"
        fw, top, bot, zm = F.frame(self.s_le + self.cr * 0.4)
        self.z_root = (top - 0.12 * F.H) if self.high else (bot + w.get("rootZ", 0.2) * F.H)
        self.thick_root, self.thick_tip = w.get("t_root", 0.145), w.get("t_tip", 0.105)
        self.wl = T.get("winglet", {"type": "none"})

    def y_le(self, x):
        return self.F.L / 2 - (self.s_le + (abs(x) - self.W) * self.tan_le)

    def z(self, x):
        return self.z_root + (abs(x) - self.W) * self.dih

    def chord(self, x):
        b = self.semi - self.W
        u = max(0.0, (abs(x) - self.W) / b)
        if self.kf > 0:
            ck = self.ck or (self.ct + (self.cr - self.ct) * (1 - self.kf) * 0.72)
            if u < self.kf:
                return lerp(self.cr, ck, u / self.kf)
            return lerp(ck, self.ct, (u - self.kf) / (1 - self.kf))
        return lerp(self.cr, self.ct, u)

    def le(self, x):
        return Vector((x, self.y_le(x), self.z(x)))

    def te(self, x):
        return self.le(x) + Vector((0, -self.chord(x), 0))

    def build(self, b):
        semi, W = self.semi, self.W
        wl = self.wl
        typ = wl.get("type", "none")
        tip_x = semi - (wl.get("h", 0) * 0.15 if typ in ("blended", "sharklet", "scimitar", "curved") else 0)
        if typ == "raked":
            tip_x = semi - wl.get("rake", 4.0)
        xs = [0.0, W]
        if self.kf:
            xs.append(W + (semi - W) * self.kf)
        xs += [lerp(W, tip_x, f) for f in (0.15, 0.55, 0.8, 0.93, 1.0)]
        xs = sorted(set(round(x, 3) for x in xs))
        up = Vector((0, 0, 1))
        secs = []
        for x in xs:
            u = max(0.0, (x - W) / (semi - W))
            th = lerp(self.thick_root, self.thick_tip, u ** 0.8)
            le = self.le(max(x, W)) if x >= W else Vector((x, self.y_le(W), self.z_root))
            secs.append((le, self.chord(max(x, W)), th, up, 0.025))
        tip = secs[-1]
        # winglets / tips continue the section list
        h = wl.get("h", 0)
        tle, tch = tip[0], tip[1]
        if typ in ("blended", "sharklet", "curved"):
            bend = 0.18 if typ == "sharklet" else (0.32 if typ == "blended" else 0.55)
            cant = wl.get("cant", 82 if typ != "curved" else 70)
            n = 5
            for i in range(1, n + 1):
                f = i / n
                ang = cant * smooth(min(1, f / (bend + 0.25)) if typ != "curved" else f)
                rad = math.radians(ang)
                x = tle.x + h * (0.35 * math.sin(math.radians(min(ang, 45))) if typ != "curved" else 0.5 * math.sin(rad * 0.5)) * f + 0.06 * h * f
                z = tle.z + h * f * (0.35 + 0.65 * f if typ == "curved" else 1.0) * min(1, ang / max(cant, 1) * 1.1)
                y = tle.y - tch * (0.55 * f ** 1.2)
                ch = tch * lerp(1.0, wl.get("taper", 0.32), f)
                secs.append((Vector((x, y, z)), ch, 0.085, roll_dir(ang, 1), 0.01))
        elif typ == "canted":
            cant = wl.get("cant", 60)
            for f in (0.35, 1.0):
                secs.append((tle + Vector((h * f * math.cos(math.radians(cant)) + 0.1, -tch * 0.45 * f, h * f * math.sin(math.radians(cant)))),
                             tch * lerp(1, 0.4, f), 0.085, roll_dir(cant * min(1, f * 2.5), 1), 0.01))
        elif typ == "raked":
            rake = wl.get("rake", 4.0)
            for f in (0.5, 1.0):
                secs.append((tle + Vector((rake * f, -tch * (0.55 * f + 0.25 * f * f), rake * f * self.dih)), tch * lerp(1, 0.25, f), 0.09, up, 0.01))
        else:
            secs.append((tle + Vector((0.08, -tch * 0.04, 0.0)), tch * 0.94, self.thick_tip * 0.7, up, 0.01))
        # the published span is to the outermost point: scale the wing spanwise so the winglet ends there
        far = max(max(p.x for p in section(sc[0], sc[1], sc[2], sc[3], n=16)) for sc in secs)
        k = (semi - W) / max(1e-6, far - W)
        secs = [(Vector((W + (sc[0].x - W) * k if sc[0].x > W else sc[0].x, sc[0].y, sc[0].z)),) + tuple(sc[1:]) for sc in secs]
        self.span_k = k
        surface(b, secs, "body", n=16)
        self.tip_point = secs[-1][0] + Vector((0, -secs[-1][1] * 0.3, 0))
        if typ in ("scimitar",):
            # split scimitar: upper winglet plus a ventral strake
            self._scimitar(b, tle, tch, h)
        if typ == "fence":
            for sg in (1, -1):
                hh = h * (0.62 if sg > 0 else 0.38)
                fsecs = [(tle + Vector((0.05, tch * 0.15, 0)), tch * 1.05, 0.07, Vector((1, 0, 0)), 0.0),
                         (tle + Vector((0.05, -tch * 0.35, sg * hh)), tch * 0.35, 0.07, Vector((1, 0, 0)), 0.0)]
                surface(b, fsecs, "body", n=8)
        # flap track fairings
        for f in self.T["wing"].get("flapTracks", [0.22, 0.42, 0.62]):
            x = W + (semi - W) * f
            te = self.te(x)
            ch = self.chord(x)
            ln, rr = ch * 0.55, max(0.16, ch * 0.055)
            for sg in (1, -1):
                o = Vector((sg * x, te.y + ln * 0.45, self.z(x) - ch * 0.03))
                b.lathe(o, Vector((0, -1, 0)), [(0, 0.0), (ln * 0.12, rr * 0.8), (ln * 0.5, rr), (ln * 0.85, rr * 0.7), (ln, 0.0)], "body", n=10,
                        cap0=False, cap1=False, squash=lambda a: (0.75, 1.0))

    def _scimitar(self, b, tle, tch, h):
        n = 5
        secs = [(tle, tch, 0.09, roll_dir(0), 0.01)]
        for i in range(1, n + 1):
            f = i / n
            ang = 80 * smooth(min(1, f / 0.4))
            secs.append((tle + Vector((0.3 * h * min(f, 0.4), -tch * 0.6 * f ** 1.1, h * f * min(1, ang / 80 * 1.1))), tch * lerp(0.95, 0.28, f), 0.085,
                         roll_dir(ang, 1), 0.01))
        surface(b, secs, "body", n=12)
        lo = [(tle + Vector((0.05, -tch * 0.25, 0)), tch * 0.6, 0.08, roll_dir(-60, 1), 0.0),
              (tle + Vector((0.45, -tch * 0.65, -h * 0.35)), tch * 0.22, 0.08, roll_dir(-70, 1), 0.0)]
        surface(b, lo, "body", n=8)


def struts(b, T, F, wing):
    if not T["wing"].get("strut"):
        return
    for sg in (-1, 1):
        x = sg * (wing.semi * 0.58)
        top = wing.le(x) + Vector((0, -wing.chord(x) * 0.3, -0.05))
        fw, t_, bot, zm = F.frame(wing.s_le + wing.cr * 0.4)
        base = Vector((sg * fw * 0.9, F.L / 2 - wing.s_le - wing.cr * 0.4, bot + 0.15))
        b.cyl(base, top, 0.035, "body", n=6)


def tailplane(b, T, F):
    t = T["htail"]
    s_le = t["le"]
    semi = t["span"] / 2
    fw, top, bot, zm = F.frame(s_le + t["root"] * 0.5)
    if t.get("pos", "fus") == "t":
        z = T["_fin_top"] - 0.25
        x0 = 0.0
    else:
        z = zm + t.get("z", 0.05) * F.H
        x0 = 0.0
    sw = math.radians(t["sweep"])
    tan_le = math.tan(sw) + (t["root"] - t["tip"]) / (4 * semi)
    dh = math.tan(math.radians(t.get("dihedral", 6)))
    y0 = F.L / 2 - s_le if t.get("pos", "fus") != "t" else T["_fin_tip_le_y"] + t.get("fwd", 0.3)
    up = Vector((0, 0, 1))
    secs = []
    for f in (0.0, 0.25, 0.7, 1.0):
        x = x0 + semi * f
        secs.append((Vector((x, y0 - x * tan_le, z + x * dh)), lerp(t["root"], t["tip"], f), lerp(0.11, 0.09, f), up, 0.0))
    secs.append((secs[-1][0] + Vector((0.05, -0.03, 0)), t["tip"] * 0.9, 0.07, up, 0.0))
    aft = min(sc[0].y - sc[1] for sc in secs) - (F.L / 2 - F.L + 0.2)     # past the tail end?
    if aft < 0:
        secs = [(sc[0] + Vector((0, -aft, 0)),) + tuple(sc[1:]) for sc in secs]
    surface(b, secs, "body", n=12)


def fin(b, T, F):
    v = T["vtail"]
    s_le = v["le"]
    fw, top, bot, zm = F.frame(s_le + v["root"] * 0.3)
    base = top - 0.35 + v.get("raise", 0.0)
    sw = math.radians(v["sweep"])
    tan_le = math.tan(sw) + (v["root"] - v["tip"]) / (4 * v["h"])
    y0 = F.L / 2 - s_le
    side = Vector((1, 0, 0))
    secs = []
    for f in (0.0, 0.08, 0.5, 0.92, 1.0):
        z = base + 0.35 + v["h"] * f if f > 0 else base
        dz = z - (base + 0.35)
        secs.append((Vector((0, y0 - max(0, dz) * tan_le, z)), lerp(v["root"], v["tip"], max(0, dz) / v["h"]), lerp(0.12, 0.1, f), side, 0.0))
    secs.append((secs[-1][0] + Vector((0, -v["tip"] * 0.04, 0.06)), v["tip"] * 0.92, 0.07, side, 0.0))
    surface(b, secs, "tail", mirror=False, n=12)
    T["_fin_top"] = secs[-2][0].z
    T["_fin_tip_le_y"] = secs[-2][0].y
    # dorsal fillet: a low surface sweeping forward along the spine
    d = v.get("dorsal", 0.0)
    if d:
        ln = v["root"] * d
        dsecs = [(Vector((0, y0 + ln, top - 0.1)), ln + v["root"] * 0.3, 0.06, side, 0.0),
                 (Vector((0, y0 + 0.1, top + v["h"] * 0.12)), v["root"] * 0.32, 0.08, side, 0.0)]
        surface(b, dsecs, "tail", mirror=False, n=8)
    return secs


# ---------------------------------------------------------------------------- engines

def turbofan(b, c, e, axis=Vector((0, 1, 0))):
    """Nacelle with its front at c (centre of the inlet), pointing along axis (forward)."""
    R, Ln = e["d"] / 2, e["l"]
    fwd = axis.normalized()
    back = -fwd
    flat = e.get("flatBottom", False)
    squash = (lambda a: (1.0, 0.82 if math.sin(a) < 0 else 1.0)) if flat else None
    b.lathe(c, back, [(0.0, R * 0.9), (Ln * 0.015, R * 0.97), (Ln * 0.045, R * 0.995)], "metal", n=32, cap0=False, cap1=False, squash=squash)
    prof = [(Ln * 0.045, R * 0.995), (Ln * 0.08, R * 1.0), (Ln * 0.3, R * 1.0), (Ln * 0.62, R * 0.92), (Ln * e.get("cowl", 0.78), R * 0.8)]
    b.lathe(c, back, prof, "engine", n=32, cap0=False, cap1=False, squash=squash)
    # inlet lip inside, then the fan face and spinner
    b.lathe(c, back, [(0.0, R * 0.9), (Ln * 0.05, R * 0.84), (Ln * 0.1, R * 0.82)], "metal", n=32, cap0=False, cap1=False, squash=squash)
    fan = c + back * (Ln * 0.1)
    b.lathe(fan, back, [(0.0, R * 0.82), (0.02, R * 0.82)], "dark", n=32, cap0=True, cap1=False, squash=squash)
    sp = R * 0.28
    b.lathe(fan + fwd * 0.01, back, [(-sp * 1.1, 0.0), (-sp * 0.5, sp * 0.75), (0.0, sp)], "metal", n=16, cap0=False, cap1=False)
    # fan blades: thin slabs round the spinner
    nb = e.get("blades", 22)
    up = Vector((0, 0, 1))
    u = fwd.cross(up).normalized()
    w = u.cross(fwd).normalized()
    for i in range(nb):
        a = 2 * math.pi * i / nb
        rd = u * math.cos(a) + w * math.sin(a)
        td = u * math.cos(a + math.pi / 2) + w * math.sin(a + math.pi / 2)
        r0, r1 = sp * 0.95, R * 0.8
        p = fan + fwd * 0.005
        quad = [p + rd * r0 + td * 0.09 + fwd * 0.04, p + rd * r1 + td * 0.16 + fwd * 0.05, p + rd * r1 - td * 0.16 - fwd * 0.05,
                p + rd * r0 - td * 0.09 - fwd * 0.04]
        b.ngon(quad, "gear")
    # core: nozzle and plug behind the cowl
    cend = c + back * (Ln * e.get("cowl", 0.78))
    core_r = R * 0.55
    b.lathe(cend, back, [(-0.15, R * 0.78), (0.0, R * 0.8 if not e.get("chevrons") else R * 0.8), (0.0, core_r),
                         (Ln * 0.12, core_r * 0.92), (Ln * 0.2, core_r * 0.8)], "metal", n=24, cap0=False, cap1=False)
    b.lathe(cend + back * (Ln * 0.2), back, [(0.0, core_r * 0.8), (0.0, core_r * 0.5), (Ln * 0.1, core_r * 0.2), (Ln * 0.13, 0.0)],
            "metal", n=16, cap0=False, cap1=False)
    if e.get("chevrons"):
        n = 14
        for i in range(n):
            a0, a1 = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n
            am = (a0 + a1) / 2
            ring = lambda a, r: cend + u * (math.cos(a) * r) + w * (math.sin(a) * r)
            tip = cend + back * (R * 0.22) + u * (math.cos(am) * R * 0.74) + w * (math.sin(am) * R * 0.74)
            b.ngon([ring(a0, R * 0.8), ring(a1, R * 0.8), tip], "engine")
    return cend


def pylon(b, top, bottom, length, y_front):
    """A pylon from the wing underside (top) to the nacelle top (bottom), chord along -y."""
    side = Vector((1, 0, 0))
    secs = [(Vector((bottom.x, y_front, bottom.z + 0.05)), length, 0.16, side, 0.0),
            (Vector((top.x, y_front - length * 0.35, top.z)), length * 0.7, 0.16, side, 0.0)]
    surface(b, secs, "engine", mirror=False, n=8)


def propeller(b, hub, e, side=1):
    R = e["prop"] / 2
    nb = e.get("blades", 6)
    fwd = Vector((0, 1, 0))
    sp = e["d"] * 0.32
    b.lathe(hub + fwd * (sp * 1.7), -fwd, [(0.0, 0.0), (sp * 0.6, sp * 0.65), (sp * 1.4, sp * 0.95), (sp * 1.7, sp)], "metal", n=16, cap0=False, cap1=True)
    for i in range(nb):
        a = 2 * math.pi * i / nb + 0.3
        rd = Vector((math.cos(a), 0, math.sin(a)))
        td = Vector((-math.sin(a), 0, math.cos(a)))
        pts = []
        for f, cw in ((0.18, 0.16), (0.4, 0.3), (0.75, 0.26), (0.97, 0.12)):
            pts.append((hub + fwd * 0.25 + rd * (R * f), cw, 0.55 - 0.4 * f))
        rings = []
        for p, cw, tw in pts:
            # a flat twisted blade: chord across the disc, pitched
            c1 = td * math.cos(tw) + fwd * math.sin(tw)
            rings.append([p + c1 * (cw * 0.5), p + c1 * (cw * 0.5) + fwd * 0.03 * 0, p - c1 * (cw * 0.5), p - c1 * (cw * 0.5) - fwd * 0.04])
        b.loft(rings, "prop", smooth_=False)


def engines(b, T, F, wing):
    out = []
    for e in T["engines"]:
        kind = e.get("kind", "wing")
        for sg in ([1, -1] if e.get("pair", True) else [1]):
            if kind == "wing":
                x = sg * e["y"]
                le = wing.le(x)
                wz = wing.z(x)
                front_y = le.y + e["fwd"]
                R = e["d"] / 2
                cz = wz - e.get("drop", R + 0.25) if not wing.high else wz - e.get("drop", R * 0.3)
                cz = max(cz, T["_ground"] + R + 0.5 + 0.08 * R)      # big fans: closer to the wing, never on the ground
                c = Vector((x, front_y, cz))
                if e.get("prop"):
                    ln = e["l"]
                    prof = [(0, e["d"] * 0.3), (ln * 0.08, e["d"] * 0.5), (ln * 0.35, e["d"] * 0.55), (ln * 0.8, e["d"] * 0.45), (ln, e["d"] * 0.12)]
                    b.lathe(c, Vector((0, -1, 0)), prof, "engine", n=20, cap0=True, cap1=True, squash=lambda a: (0.85, 1.05))
                    propeller(b, c + Vector((0, 0.05, 0)), e, sg)
                    e["_cz"] = cz
                else:
                    turbofan(b, c, e)
                    pylon(b, Vector((x, 0, wz - 0.1)), Vector((x, 0, cz + R * 0.85)), e["l"] * 0.8, front_y - e["l"] * 0.25)
            elif kind == "rear":
                s = e["s"]
                fw, top, bot, zm = F.frame(s + e["l"] * 0.5)
                R = e["d"] / 2
                x = sg * (fw + R + e.get("gap", 0.35))
                c = Vector((x, F.L / 2 - s, zm + e.get("z", 0.15) * F.H))
                turbofan(b, c, e)
                side = Vector((0, 0, 1))
                secs = [(Vector((sg * fw * 0.7, c.y - e["l"] * 0.25, c.z)), e["l"] * 0.55, 0.14, side, 0.0),
                        (Vector((x - sg * R * 0.85, c.y - e["l"] * 0.3, c.z)), e["l"] * 0.5, 0.14, side, 0.0)]
                surface(b, secs, "engine", mirror=False, n=8)
            elif kind == "nose":
                fw, top, bot, zm = F.frame(0.3)
                propeller(b, Vector((0, F.L / 2 + 0.05, F.point(0.0, 0.0).z)), e)
            elif kind == "tail":
                s = e["s"]
                fw, top, bot, zm = F.frame(s + e["l"] * 0.5)
                R = e["d"] / 2
                c = Vector((0, F.L / 2 - s, top + R * 0.75))
                turbofan(b, c, e)
            out.append(e)
    return out


# ---------------------------------------------------------------------------- landing gear

def wheel(b, c, r, wdt):
    ax = Vector((1, 0, 0))
    b.lathe(c + ax * (-wdt / 2), ax, [(0, r * 0.55), (0, r * 0.88), (0.04, r), (wdt - 0.04, r), (wdt, r * 0.88), (wdt, r * 0.55)], "dark", n=20,
            cap0=False, cap1=False)
    for sg in (-1, 1):
        b.lathe(c + ax * (sg * wdt / 2), ax * sg, [(0, r * 0.55), (0, 0.0)], "gear", n=12, cap0=False, cap1=False)


def gear_leg(b, top, wheels, r, wdt, ground, bogie_len):
    """A leg from top straight down to the axle line, with wheels: 2 (side by side), 4 (2x2) or 6 (3x2)."""
    rows = {2: [0.0], 4: [-bogie_len / 2, bogie_len / 2], 6: [-bogie_len / 2, 0.0, bogie_len / 2]}.get(wheels, [0.0])
    axle_z = ground + r
    b.cyl(Vector((top.x, top.y, axle_z + (0.25 if len(rows) > 1 else 0.0))), top, max(0.09, r * 0.22), "gear", n=10)
    b.cyl(Vector((top.x, top.y, axle_z + 0.25)), Vector((top.x, top.y, axle_z + r * 1.6)), max(0.12, r * 0.3), "metal", n=10)
    if len(rows) > 1:
        b.box((top.x, top.y, axle_z + 0.1), (0.22, bogie_len + 0.4, 0.22), "gear")
    for dy in rows:
        for sg in (-1, 1):
            wheel(b, Vector((top.x + sg * (wdt / 2 + 0.07), top.y + dy, axle_z)), r, wdt)


def landing_gear(b, T, F, wing, ground):
    g = T["gear"]
    s_nose = g["nose"]
    s_main = s_nose + g["wheelbase"]
    rn, rm = g.get("noseR", 0.38), g.get("mainR", 0.56)
    fw, top, bot, zm = F.frame(s_nose)
    gear_leg(b, Vector((0, F.L / 2 - s_nose, bot + 0.2)), 2, rn, rn * 0.6, ground, 0)
    # nose gear doors
    for sg in (-1, 1):
        b.box((sg * 0.3, F.L / 2 - s_nose + 0.7, bot - 0.32), (0.03, 1.5, 0.6), "body")
    track = g["track"]
    mw = g.get("mainWheels", 2)
    for sg in (-1, 1):
        x = sg * track / 2
        if wing.high:
            fwm, topm, botm, zmm = F.frame(s_main)
            topz = botm + 0.4
            x = sg * max(track / 2, fwm * 0.7)
            if track / 2 > fwm * 1.6 and T["engines"][0].get("kind") == "wing":     # gear in the nacelles (Dash 8)
                e0 = T["engines"][0]
                topz = wing.z(x) - e0["d"] * 0.6
        else:
            topz = wing.z(x) - 0.1
        gear_leg(b, Vector((x, F.L / 2 - s_main, topz)), mw, rm, rm * 0.65, ground, g.get("bogie", 1.45))
    for bg in g.get("body", []):
        for sg in ((-1, 1) if bg["x"] > 0.01 else (1,)):
            x = sg * bg["x"]
            fwb, topb, botb, zmb = F.frame(bg["s"])
            gear_leg(b, Vector((x, F.L / 2 - bg["s"], botb + 0.3)), bg.get("wheels", 4), rm, rm * 0.65, ground, bg.get("bogie", 1.45))
    return s_nose


# ---------------------------------------------------------------------------- small details

def antennas(b, F, T):
    for s, up in ((F.L * 0.3, True), (F.L * 0.55, True), (F.L * 0.4, False), (F.L * 0.62, False)):
        fw, top, bot, zm = F.frame(s)
        z = top if up else bot
        sg = 1 if up else -1
        side = Vector((1, 0, 0))
        secs = [(Vector((0, F.L / 2 - s + 0.15, z - sg * 0.05)), 0.45, 0.12, side, 0.0), (Vector((0, F.L / 2 - s - 0.05, z + sg * 0.32)), 0.18, 0.12, side, 0.0)]
        surface(b, secs, "seam", mirror=False, n=6)
    # anti-collision beacons (red domes in the page's light; here just small bumps)
    for s, up in ((F.L * 0.42, True), (F.L * 0.45, False)):
        fw, top, bot, zm = F.frame(s)
        z = top if up else bot
        b.lathe(Vector((0, F.L / 2 - s, z)), Vector((0, 0, 1 if up else -1)), [(0, 0.12), (0.08, 0.08), (0.11, 0.0)], "seam", n=10, cap0=False, cap1=False)


def apu(b, F):
    end = F.Lb if F.prof else F.L
    w, top, bot, zm = F.frame(end - 0.01)
    r = max(0.12, min(w * 0.7, (top - bot) * 0.3))
    b.lathe(Vector((0, F.L / 2 - end - 0.005, (top + bot) / 2)), Vector((0, -1, 0)), [(0, r), (0.04, r * 0.85), (0.04, 0.0)], "dark", n=14,
            cap0=False, cap1=False)


# ---------------------------------------------------------------------------- one type

def build_type(code, T):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if T["fus"].get("profile"):
        T["_profile"] = PROFILES[T["fus"]["profile"]]
    F = Fuselage(T)
    wing = Wing(T, F)
    b = Builder()
    F.build(b)
    windscreen(b, F, T)
    cabin_windows(b, F, T)
    doors(b, F, T)
    wing.build(b)
    struts(b, T, F, wing)
    fin(b, T, F)
    tailplane(b, T, F)
    # the ground: where the spec's overall height puts it below the fin tip (belly clearance kept sensible)
    bot_main = F.frame(T["gear"]["nose"] + T["gear"]["wheelbase"])[2]
    ground = T["_fin_top"] - T["height"]
    clear = max(T.get("clearMin", 0.45), min(4.0, bot_main - ground))
    ground = bot_main - clear
    T["_ground"] = ground
    engines(b, T, F, wing)
    s_nose = landing_gear(b, T, F, wing, ground)
    antennas(b, F, T)
    apu(b, F)
    ob = b.finish(code)
    # put the wheels on the ground (z = 0) and check the height against the spec
    zs = [v.co.z for v in ob.data.vertices]
    lo, hi = ground, max(zs)
    for v in ob.data.vertices:
        v.co.z -= lo
    ob.data.update()
    lights = {
        "light_right": wing.tip_point, "light_left": Vector((-wing.tip_point.x, wing.tip_point.y, wing.tip_point.z)),
        "light_tail": Vector((0, F.L / 2 - (F.Lb if F.prof else F.L), sum(F.frame((F.Lb if F.prof else F.L) - 0.01)[1:3]) / 2)),
        "light_beacon": Vector((0, F.L / 2 - F.L * 0.42, F.frame(F.L * 0.42)[1] + 0.15)),
        "light_landing": Vector((0, F.L / 2 - s_nose + 0.4, F.frame(s_nose)[2] - 0.6)),
    }
    for nm, p in lights.items():
        e = bpy.data.objects.new(nm, None)
        e.location = p - Vector((0, 0, lo))
        bpy.context.collection.objects.link(e)
    return ob, hi - lo


def export(code, T):
    ob, height = build_type(code, T)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, code + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=True, export_texcoords=False,
                              export_materials="EXPORT", export_extras=False, export_animations=False,
                              export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
                              export_draco_position_quantization=14, export_draco_normal_quantization=10)
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    print("type %-5s %-22s %6d triangles %7d bytes  height %.1f (spec %.1f)" % (code, T.get("name", ""), tris, os.path.getsize(path), height, T.get("height", 0)))


if __name__ == "__main__":
    specs = json.load(open(os.path.join(HERE, "aircraft-types.json"), encoding="utf-8"))
    PROFILES = specs.get("profiles", {})
    types = {k: v for k, v in specs["types"].items() if not ONLY or k in ONLY}
    for code, T in types.items():
        base = T.get("base")
        if base:                                          # a variant: the base type's spec with these fields replaced
            merged = json.loads(json.dumps(specs["types"][base]))
            for k, v in T.items():
                if k != "base":
                    merged[k] = v
            T = merged
        export(code, T)
    if not ONLY:
        index = {"types": sorted(specs["types"].keys()), "alias": specs.get("alias", {})}
        with open(os.path.join(OUT, "index.json"), "w") as fh:
            json.dump(index, fh, indent=1, sort_keys=True)
        print("index.json:", len(index["types"]), "types,", len(index["alias"]), "aliases")
