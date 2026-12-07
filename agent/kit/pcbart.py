"""pcbart: PCB art boards (business cards, badges, coasters) for KiCad 10, from Python.

Tested building blocks, so a board script is a few dozen lines: an outline, text turned into polygons with real
letter holes, QR codes, lines, shapes and traced logos, each put on a "finish" (silk, gold, copper, bare), then a
.kicad_pcb with its project file, DRC, renders and a Gerber zip for JLCPCB.

Coordinates are millimetres, origin at the board's top-left corner, y pointing down (KiCad's own).
Back-side art is drawn as seen from the back: pcbart mirrors it into board coordinates for you.

    from pcbart import Board
    b = Board(88.9, 50.8, corner=3.0, mask="Black")           # US business card
    name = b.text("Dana Whitfield", cap=3.2, weight="Bold")
    b.add(b.place(name, left=6, top=6), "silk")
    b.add(b.place(b.text("979-555-0187", cap=1.8), left=6, bottom=44), "gold")
    b.save("out/card.kicad_pcb")       # checks fit and feature sizes first; raises with the reason
    print(b.drc("out/card.kicad_pcb"))  # {'errors': 0, 'warnings': 0, 'items': [...]}
    b.render("out/card.kicad_pcb")      # out/card_front.png, out/card_back.png: look at both
    b.gerbers("out/card.kicad_pcb")     # out/card_gerbers.zip
"""
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import uuid
import zipfile

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from shapely import affinity
from shapely.geometry import GeometryCollection, LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import split, unary_union

KICAD_CLI = os.environ.get("KICAD_CLI", r"D:\Downloads\KiCad_10.0.8\bin\kicad-cli.exe")
FONT_DIRS = [os.path.join(os.path.expanduser("~"), ".redstone", "code", "fonts"), r"C:\Windows\Fonts"]

# What each finish means on the board, front side (back side uses B.*).
#   silk:   printed ink (white on most masks, black on white mask)
#   gold:   exposed copper with the mask opened over it (ENIG gold, or HASL silver)
#   copper: copper under the mask: a subtle, slightly lighter tint of the mask colour
#   bare:   mask opened with no copper: the bare FR4 shows (pale yellow-green, translucent)
FINISHES = {"silk": ("SilkS",), "gold": ("Cu", "Mask"), "copper": ("Cu",), "bare": ("Mask",)}
# Smallest features a fab like JLCPCB makes reliably (mm).
MIN_SILK = 0.15
MIN_COPPER = 0.15
SILK_EDGE = 0.3   # silk kept this far inside the board edge
COPPER_EDGE = 0.5  # copper kept this far inside the board edge
MASK_COLORS = ["Green", "Red", "Blue", "Purple", "Black", "White", "Yellow"]


def _parts(g):
    if g is None or g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    if hasattr(g, "geoms"):
        out = []
        for x in g.geoms:
            out += _parts(x)
        return out
    return []


def _holefree(g):
    """KiCad polygons can't have holes: split each polygon through its holes until none are left."""
    out, stack = [], _parts(g)
    while stack:
        p = stack.pop()
        if p.area < 1e-5:
            continue
        if not p.interiors:
            out.append(p)
            continue
        hx = p.interiors[0].centroid.x
        cut = LineString([(hx, p.bounds[1] - 1), (hx, p.bounds[3] + 1)])
        stack += [q for q in split(p, cut).geoms if isinstance(q, Polygon)]
    return out


class _FlatPen(BasePen):
    def __init__(self, gs, step):
        super().__init__(gs)
        self.contours, self.cur, self.step = [], None, step

    def _moveTo(self, p):
        self.cur = [p]

    def _lineTo(self, p):
        self.cur.append(p)

    def _qCurveToOne(self, p1, p2):
        p0 = self.cur[-1]
        n = max(4, int(math.dist(p0, p1) + math.dist(p1, p2)) // self.step)
        for i in range(1, n + 1):
            t = i / n
            self.cur.append(((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0],
                             (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]))

    def _curveToOne(self, p1, p2, p3):
        p0 = self.cur[-1]
        n = max(4, int(math.dist(p0, p1) + math.dist(p1, p2) + math.dist(p2, p3)) // self.step)
        for i in range(1, n + 1):
            t = i / n
            a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
            self.cur.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))

    def _closePath(self):
        if self.cur and len(self.cur) > 2:
            self.contours.append(self.cur)
        self.cur = None

    _endPath = _closePath


_font_cache = {}


def find_font(font="Inter", weight="Regular"):
    """A font file: a path, or a family plus weight looked up in ~/.redstone/code/fonts and Windows' fonts.
    Inter (Regular, Medium, SemiBold, Bold) is always there; Windows has e.g. arial/arialbd, bahnschrift,
    consola/consolab, segoeui/segoeuib, CascadiaCode."""
    if os.path.isfile(font):
        return font
    names = [f"{font}-{weight}.ttf", f"{font}{weight}.ttf", f"{font}.ttf", f"{font}.otf", f"{font}-{weight}.otf"]
    for d in FONT_DIRS:
        for n in names:
            p = os.path.join(d, n)
            if os.path.isfile(p):
                return p
    raise FileNotFoundError(f"No font {font!r} {weight!r} in {FONT_DIRS}. Pass a .ttf path, or use Inter.")


def _font(path):
    if path not in _font_cache:
        import uharfbuzz as hb
        tt = TTFont(path)
        _font_cache[path] = (tt, hb.Font(hb.Face(hb.Blob.from_file_path(path))))
    return _font_cache[path]


def text(s, cap=2.0, font="Inter", weight="Regular", tracking=0.0):
    """A line of text as polygons, with real holes in o, e, a, 0, 8 and the like.
    cap: height of a capital letter in mm (Bold names on a card: 2.5 to 4; contact lines: 1.4 to 2; never under 1.0).
    tracking: extra space between letters, in ems (0.05 to 0.2 for small caps-style labels).
    The baseline is at y=0 and the text starts at x=0; move it with place()."""
    import uharfbuzz as hb
    path = find_font(font, weight)
    tt, hbf = _font(path)
    upm = tt["head"].unitsPerEm
    capu = getattr(tt["OS/2"], "sCapHeight", 0) or 0.7 * upm
    k = cap / capu
    buf = hb.Buffer()
    buf.add_str(s)
    buf.guess_segment_properties()
    hb.shape(hbf, buf, {"kern": True, "liga": False})
    order, gs = tt.getGlyphOrder(), tt.getGlyphSet()
    x, ink = 0.0, []
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        pen = _FlatPen(gs, max(10, upm // 40))
        gs[order[info.codepoint]].draw(pen)
        g = None
        for c in pen.contours:
            P = Polygon([((x + pos.x_offset + px) * k, -(py + pos.y_offset) * k) for px, py in c]).buffer(0)
            g = P if g is None else g.symmetric_difference(P)  # even-odd: inner contours become holes
        if g is not None and not g.is_empty:
            ink.append(g)
        x += pos.x_advance + tracking * upm
    return unary_union(ink) if ink else GeometryCollection()


def place(g, left=None, right=None, center_x=None, top=None, bottom=None, center_y=None, baseline=None):
    """Move a shape: give one horizontal anchor (left, right or center_x) and one vertical (top, bottom, center_y,
    or baseline for text made by text())."""
    minx, miny, maxx, maxy = g.bounds
    dx = (left - minx if left is not None else right - maxx if right is not None
          else center_x - (minx + maxx) / 2 if center_x is not None else 0)
    dy = (top - miny if top is not None else bottom - maxy if bottom is not None
          else center_y - (miny + maxy) / 2 if center_y is not None else baseline if baseline is not None else 0)
    return affinity.translate(g, dx, dy)


def size(g):
    """(width, height) of a shape in mm."""
    minx, miny, maxx, maxy = g.bounds
    return maxx - minx, maxy - miny


def line(points, width=0.3, cap="round"):
    """A stroked path (traces, rules, circuit art). cap: round, flat or square."""
    style = {"round": 1, "flat": 2, "square": 3}[cap]
    return LineString(points).buffer(width / 2, cap_style=style, join_style=1)


def circle(x, y, r):
    return Point(x, y).buffer(r, quad_segs=32)


def ring(x, y, r_outer, r_inner):
    return circle(x, y, r_outer).difference(circle(x, y, r_inner))


def rect(x, y, w, h, r=0.0):
    """A rectangle from its top-left corner, optionally with rounded corners of radius r."""
    if r <= 0:
        return box(x, y, x + w, y + h)
    return box(x + r, y + r, x + w - r, y + h - r).buffer(r, quad_segs=16)


def qr(data, size_mm, x=0.0, y=0.0, border=0, error="m"):
    """A QR code as polygons, size_mm wide, top-left at (x, y). Keep modules at least 0.4 mm (size_mm / modules),
    so a 20-character URL needs about 12 mm. Put it on silk, or on gold for a QR that shines; test it with a phone
    on the render before ordering."""
    import segno
    q = segno.make(data, error=error, micro=False)
    rows = [list(r) for r in q.matrix]
    n = len(rows) + 2 * border
    m = size_mm / n
    boxes = []
    for r, row in enumerate(rows):
        c = 0
        while c < len(row):
            if row[c]:
                c0 = c
                while c < len(row) and row[c]:
                    c += 1
                boxes.append(box(x + (c0 + border) * m, y + (r + border) * m, x + (c + border) * m, y + (r + border + 1) * m))
            else:
                c += 1
    return unary_union(boxes).buffer(0.001, join_style=2).buffer(-0.001, join_style=2)


def trace_image(path, width_mm, threshold=128, invert=False, simplify=0.03):
    """A logo from a PNG/JPG: dark pixels (or light, with invert=True) become polygons, width_mm wide, top-left at
    (0, 0). Use a high-contrast image at least 600 px wide."""
    from PIL import Image
    im = Image.open(path).convert("L")
    w, h = im.size
    px = im.load()
    m = width_mm / w
    boxes = []
    for yy in range(h):
        xx = 0
        while xx < w:
            on = (px[xx, yy] < threshold) != invert
            if on:
                x0 = xx
                while xx < w and ((px[xx, yy] < threshold) != invert):
                    xx += 1
                boxes.append(box(x0 * m, yy * m, xx * m, (yy + 1) * m))
            else:
                xx += 1
    return unary_union(boxes).simplify(simplify)


def _uid(seed):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"pcbart/{seed}"))


class Board:
    """One board. finishes: silk, gold, copper, bare (see FINISHES). mask: Green, Red, Blue, Purple, Black, White or
    Yellow. silk: White or Black. finish: ENIG (gold) or HASL (silver). thickness: 0.6, 0.8, 1.0, 1.2 or 1.6 mm
    (0.8 or 1.0 feel like a card)."""

    def __init__(self, width, height, corner=3.0, mask="Black", silk="White", finish="ENIG", thickness=1.0, outline=None):
        if mask not in MASK_COLORS:
            raise ValueError(f"mask must be one of {MASK_COLORS}")
        self.w, self.h = float(width), float(height)
        self.corner = corner
        self.mask, self.silk, self.finish, self.thickness = mask, silk, finish, thickness
        self.outline = outline if outline is not None else rect(0, 0, self.w, self.h, corner)
        self.items = []  # (geometry in board coordinates, finish, side, label)

    # ---- drawing
    text = staticmethod(text)
    place = staticmethod(place)
    size = staticmethod(size)
    line = staticmethod(line)
    circle = staticmethod(circle)
    ring = staticmethod(ring)
    rect = staticmethod(rect)
    qr = staticmethod(qr)
    trace_image = staticmethod(trace_image)

    def mirror(self, g):
        """Flip a shape left-right across the board (what add(side="back") does)."""
        return affinity.scale(g, xfact=-1, yfact=1, origin=(self.w / 2, 0))

    def add(self, g, finish="silk", side="front", label=""):
        """Put a shape on the board. side="back": draw it as seen from the back; it is mirrored for you."""
        if finish not in FINISHES:
            raise ValueError(f"finish must be one of {list(FINISHES)}")
        if side not in ("front", "back"):
            raise ValueError('side must be "front" or "back"')
        if g is None or g.is_empty:
            raise ValueError(f"empty shape {label!r}")
        geom = self.mirror(g) if side == "back" else g
        self.items.append((geom, finish, side, label or finish))
        return geom

    def inner(self, margin):
        """The board shrunk by margin: where art must stay."""
        return self.outline.buffer(-margin, join_style=2)

    # ---- checks
    def check(self):
        """Problems a fab or a reader would hit. Returns a list of strings (empty when all is well)."""
        problems = []
        for g, finish, side, label in self.items:
            edge = SILK_EDGE if finish == "silk" else COPPER_EDGE
            out = g.difference(self.inner(edge))
            if out.area > 0.001:
                b = out.bounds
                problems.append(f"{side} {finish} {label!r} goes past the {edge} mm edge margin "
                                f"(by {out.area:.2f} mm2 around x {b[0]:.1f}-{b[2]:.1f}, y {b[1]:.1f}-{b[3]:.1f}): move or shrink it")
            minw = MIN_SILK if finish == "silk" else MIN_COPPER
            thin = g.difference(g.buffer(-minw / 2, join_style=2).buffer(minw / 2, join_style=2))
            if g.area > 0 and thin.area / g.area > 0.05:
                problems.append(f"{side} {finish} {label!r}: {100 * thin.area / g.area:.0f}% of it is thinner than "
                                f"{minw} mm and won't print cleanly: make it bigger or bolder")
        for side in ("front", "back"):
            silk = unary_union([g for g, f, s, _ in self.items if s == side and f == "silk"])
            opened = unary_union([g for g, f, s, _ in self.items if s == side and f in ("gold", "bare")])
            if not silk.is_empty and not opened.is_empty and silk.intersection(opened).area > 0.01:
                problems.append(f"{side}: silk overlaps gold or bare areas; the fab clips silk off openings, so that "
                                "part of the silk will be missing. Keep them apart.")
        return problems

    # ---- output
    def _layers(self):
        """Geometry per KiCad layer."""
        out = {}
        for g, finish, side, _ in self.items:
            pre = "F." if side == "front" else "B."
            for suffix in FINISHES[finish]:
                out.setdefault(pre + suffix, []).append(g)
        return {k: unary_union(v) for k, v in out.items()}

    def _outline_sx(self):
        lines = []
        coords = list(self.outline.exterior.coords)
        for i, (a, b) in enumerate(zip(coords, coords[1:])):
            lines.append(f'\t(gr_line (start {a[0]:.4f} {a[1]:.4f}) (end {b[0]:.4f} {b[1]:.4f}) '
                         f'(stroke (width 0.05) (type default)) (layer "Edge.Cuts") (uuid "{_uid(f"edge{i}")}"))\n')
        return "".join(lines)

    def save(self, path, force=False):
        """Write path (.kicad_pcb) and its .kicad_pro. Runs check() first and raises on problems unless force=True."""
        problems = self.check()
        if problems and not force:
            raise ValueError("Board problems:\n- " + "\n- ".join(problems))
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        n = 0
        body = []
        order = ["F.Cu", "B.Cu", "F.Mask", "B.Mask", "F.SilkS", "B.SilkS"]
        layers = self._layers()
        for layer in order:
            for p in _holefree(layers.get(layer)):
                pts = list(p.exterior.coords)[:-1]
                if Polygon(pts).exterior.is_ccw:
                    pts = pts[::-1]
                xy = " ".join(f"(xy {x:.4f} {y:.4f})" for x, y in pts)
                n += 1
                body.append(f'\t(gr_poly\n\t\t(pts {xy})\n\t\t(stroke (width 0) (type solid))\n\t\t(fill yes)\n'
                            f'\t\t(layer "{layer}")\n\t\t(uuid "{_uid(f"{path}/{n}")}")\n\t)\n')
        silk = "Black" if self.silk.lower() == "black" else "White"
        diel = round(self.thickness - 0.09, 3)
        head = f"""(kicad_pcb
\t(version 20260206)
\t(generator "pcbart")
\t(generator_version "10.0")
\t(general (thickness {self.thickness}) (legacy_teardrops no))
\t(paper "A4")
\t(layers
\t\t(0 "F.Cu" signal) (2 "B.Cu" signal) (9 "F.Adhes" user "F.Adhesive") (11 "B.Adhes" user "B.Adhesive")
\t\t(13 "F.Paste" user) (15 "B.Paste" user) (5 "F.SilkS" user "F.Silkscreen") (7 "B.SilkS" user "B.Silkscreen")
\t\t(1 "F.Mask" user) (3 "B.Mask" user) (17 "Dwgs.User" user "User.Drawings") (19 "Cmts.User" user "User.Comments")
\t\t(25 "Edge.Cuts" user) (27 "Margin" user) (31 "F.CrtYd" user "F.Courtyard") (29 "B.CrtYd" user "B.Courtyard")
\t\t(35 "F.Fab" user) (33 "B.Fab" user)
\t)
\t(setup
\t\t(stackup
\t\t\t(layer "F.SilkS" (type "Top Silk Screen") (color "{silk}"))
\t\t\t(layer "F.Paste" (type "Top Solder Paste"))
\t\t\t(layer "F.Mask" (type "Top Solder Mask") (color "{self.mask}") (thickness 0.01))
\t\t\t(layer "F.Cu" (type "copper") (thickness 0.035))
\t\t\t(layer "dielectric 1" (type "core") (thickness {diel}) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
\t\t\t(layer "B.Cu" (type "copper") (thickness 0.035))
\t\t\t(layer "B.Mask" (type "Bottom Solder Mask") (color "{self.mask}") (thickness 0.01))
\t\t\t(layer "B.Paste" (type "Bottom Solder Paste"))
\t\t\t(layer "B.SilkS" (type "Bottom Silk Screen") (color "{silk}"))
\t\t\t(copper_finish "{self.finish}")
\t\t\t(dielectric_constraints no)
\t\t)
\t\t(pad_to_mask_clearance 0)
\t\t(allow_soldermask_bridges_in_footprints no)
\t\t(tenting (front yes) (back yes))
\t\t(pcbplotparams (layerselection 0x00000000_00000000_55555555_5755f5ff) (usegerberextensions no)
\t\t\t(usegerberattributes yes) (usegerberadvancedattributes yes) (creategerberjobfile yes) (svgprecision 4)
\t\t\t(plotframeref no) (mode 1) (useauxorigin no) (outputformat 1) (mirror no) (drillshape 1)
\t\t\t(scaleselection 1) (outputdirectory ""))
\t)
\t(net 0 "")
"""
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(head + self._outline_sx() + "".join(body) + ")\n")
        pro = {
            "board": {"design_settings": {
                "defaults": {"board_outline_line_width": 0.05},
                "rules": {"min_clearance": 0.15, "min_copper_edge_clearance": COPPER_EDGE - 0.01, "min_track_width": 0.15,
                          "min_silk_clearance": 0.0, "min_text_height": 0.8, "min_text_thickness": 0.12,
                          "solder_mask_to_copper_clearance": 0.0, "max_error": 0.005},
                "rule_severities": {"lib_footprint_issues": "ignore", "lib_footprint_mismatch": "ignore",
                                    "missing_courtyard": "ignore", "silk_over_copper": "ignore",
                                    "silk_overlap": "ignore"}}},
            "meta": {"filename": os.path.basename(path)[:-len(".kicad_pcb")] + ".kicad_pro", "version": 3},
        }
        with open(path[: -len(".kicad_pcb")] + ".kicad_pro", "w", encoding="utf-8", newline="\n") as f:
            json.dump(pro, f, indent=2)
        return {"polygons": n, "problems": problems}

    def drc(self, path):
        """KiCad's design rule check. Returns {'errors': n, 'warnings': n, 'items': ['type: description', ...]}."""
        out = path[: -len(".kicad_pcb")] + "_drc.json"
        subprocess.run([KICAD_CLI, "pcb", "drc", "--format", "json", "--severity-error", "--severity-warning",
                        "-o", out, path], capture_output=True, check=False)
        rep = json.load(open(out, encoding="utf-8"))
        items = [f"{v.get('type')}: {v.get('description')}" for v in rep.get("violations", [])]
        errs = sum(1 for v in rep.get("violations", []) if v.get("severity") == "error")
        return {"errors": errs, "warnings": len(items) - errs, "items": items[:30], "report": out}

    def render(self, path, width=2400, height=1400):
        """Photo-style renders of both sides: <name>_front.png and <name>_back.png next to the board. Look at both."""
        stem = path[: -len(".kicad_pcb")]
        outs = []
        for side, name in (("top", "front"), ("bottom", "back")):
            o = f"{stem}_{name}.png"
            r = subprocess.run([KICAD_CLI, "pcb", "render", "--quality", "high", "--use-board-stackup-colors",
                                "--width", str(width), "--height", str(height), "--background", "opaque",
                                "--zoom", "1.05", "--side", side, "-o", o, path], capture_output=True, text=True)
            if r.returncode != 0 or not os.path.exists(o):
                raise RuntimeError(f"render failed: {r.stderr[-500:]}")
            outs.append(o)
        return outs

    def gerbers(self, path, zip_path=None):
        """Gerbers and drill files zipped for JLCPCB (no paste layers). Returns the zip's path."""
        zip_path = zip_path or path[: -len(".kicad_pcb")] + "_gerbers.zip"
        tmp = tempfile.mkdtemp()
        try:
            subprocess.run([KICAD_CLI, "pcb", "export", "gerbers", "--board-plot-params", "--output", tmp + os.sep, path],
                           check=True, capture_output=True)
            subprocess.run([KICAD_CLI, "pcb", "export", "drill", "--excellon-separate-th", "--output", tmp + os.sep, path],
                           check=True, capture_output=True)
            for n in os.listdir(tmp):
                if "Paste" in n:
                    os.remove(os.path.join(tmp, n))
            jobs = [n for n in os.listdir(tmp) if n.endswith(".gbrjob")]
            if jobs:
                j = json.load(open(os.path.join(tmp, jobs[0]), encoding="utf-8"))
                j["FilesAttributes"] = [a for a in j.get("FilesAttributes", []) if "Paste" not in a["Path"]]
                json.dump(j, open(os.path.join(tmp, jobs[0]), "w", encoding="utf-8", newline="\n"), indent=2)
            with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
                for n in sorted(os.listdir(tmp)):
                    z.write(os.path.join(tmp, n), n)
            return zip_path
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
