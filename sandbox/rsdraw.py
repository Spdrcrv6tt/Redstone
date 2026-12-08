"""rsdraw: exact drawings of flat parts for Redstone's run_python. One set of geometry is saved as a PNG to look at
and a DXF to cut from, so the picture and the file always agree. It can also show what's in an existing DXF.

    from rsdraw import Drawing
    d = Drawing("drain-grate-11.5in", units="in")
    d.rect(11.5, 11.5, r=0.25)                  # the outline, centred on (0, 0)
    d.hole((0, 0), 0.75)
    d.bolt_circle(3.0, 6, 0.75)                 # 6 holes evenly on a 3.00" circle
    d.bolt_circle(5.8, 12, 0.75, start=15)      # 12 holes, the first at 15 degrees
    d.overall()                                 # overall width and height dimensions
    d.note('19x Ø0.750" holes')
    d.check()                                   # prints sizes, hole spacing, edge margins and any problem
    d.save()                                    # drain-grate-11.5in.png and drain-grate-11.5in.dxf

    import rsdraw
    rsdraw.show_dxf("part.dxf")                 # part.png, plus a printed summary of the file

Coordinates are (x, y) in the drawing's units, y up. Angles are degrees, counter-clockwise from +x.
"""
import math
import os

__all__ = ["Drawing", "show_dxf", "load_dxf"]

INK = "#1b1b1b"
PLATE = "#dde2e8"
BLUE = "#1f5fbf"
UNITS = {"mm": "mm", "millimeter": "mm", "millimeters": "mm", "in": "in", "inch": "in", "inches": "in", "cm": "cm"}
_TAN225 = math.tan(math.radians(22.5))


def _pt(p):
    return (float(p[0]), float(p[1]))


def _bulge_points(p, q, bulge, steps=24):
    """Points along a polyline segment from p to q (without p); a bulge is tan(sweep/4), positive counter-clockwise."""
    if abs(bulge) < 1e-12:
        return [q]
    (x1, y1), (x2, y2) = p, q
    c = math.hypot(x2 - x1, y2 - y1)
    if c < 1e-12:
        return [q]
    sweep = 4 * math.atan(bulge)
    r = c / (2 * math.sin(abs(sweep) / 2))
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    nx, ny = -(y2 - y1) / c, (x2 - x1) / c  # left of p -> q
    k = (c / 2) * (1 - bulge * bulge) / (2 * bulge)
    cx, cy = mx + nx * k, my + ny * k
    a0 = math.atan2(y1 - cy, x1 - cx)
    n = max(4, int(steps * abs(sweep) / math.pi * 2))
    return [(cx + r * math.cos(a0 + sweep * i / n), cy + r * math.sin(a0 + sweep * i / n)) for i in range(1, n + 1)]


def _sample(verts, closed):
    """(x, y[, bulge]) vertices to a list of points."""
    vs = [(float(v[0]), float(v[1]), float(v[2]) if len(v) > 2 else 0.0) for v in verts]
    if not vs:
        return []
    pts = [(vs[0][0], vs[0][1])]
    last = len(vs) if closed else len(vs) - 1
    for i in range(last):
        a, b = vs[i], vs[(i + 1) % len(vs)]
        pts += _bulge_points((a[0], a[1]), (b[0], b[1]), a[2])
    return pts


def _circle_points(c, r, n=96):
    return [(c[0] + r * math.cos(2 * math.pi * i / n), c[1] + r * math.sin(2 * math.pi * i / n)) for i in range(n)]


def _rounded_rect(x0, y0, x1, y1, r):
    """Counter-clockwise vertices with bulges for a rectangle with corner radius r."""
    r = max(0.0, min(r, (x1 - x0) / 2, (y1 - y0) / 2))
    if r <= 0:
        return [(x0, y0, 0), (x1, y0, 0), (x1, y1, 0), (x0, y1, 0)]
    b = _TAN225
    return [(x0 + r, y0, 0), (x1 - r, y0, b), (x1, y0 + r, 0), (x1, y1 - r, b), (x1 - r, y1, 0), (x0 + r, y1, b), (x0, y1 - r, 0), (x0, y0 + r, b)]


class _Shape:
    """A closed contour: kind "poly" (vertices with bulges) or "circle" (centre and radius)."""

    def __init__(self, kind, verts=None, center=None, r=None, info=""):
        self.kind, self.verts, self.center, self.r, self.info = kind, verts, center, r, info

    def points(self):
        return _circle_points(self.center, self.r) if self.kind == "circle" else _sample(self.verts, True)

    def bounds(self):
        if self.kind == "circle":
            (x, y), r = self.center, self.r
            return x - r, y - r, x + r, y + r
        pts = self.points()
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        return min(xs), min(ys), max(xs), max(ys)

    def geom(self):
        from shapely.geometry import Point, Polygon

        if self.kind == "circle":
            return Point(self.center).buffer(self.r, quad_segs=64)
        poly = Polygon(self.points())
        return poly if poly.is_valid else poly.buffer(0)

    def where(self, u):
        if self.kind == "circle":
            return f"Ø{u(2 * self.r)} at ({self.center[0]:.4g}, {self.center[1]:.4g})"
        x0, y0, x1, y1 = self.bounds()
        return self.info or f"cutout around ({(x0 + x1) / 2:.4g}, {(y0 + y1) / 2:.4g})"


class Drawing:
    """A flat part: outline, holes and cutouts, construction lines, dimensions and notes."""

    def __init__(self, name="drawing", units="mm", title=None):
        u = UNITS.get(str(units).lower().strip())
        if not u:
            raise ValueError('units must be "mm", "cm" or "in"')
        self.name, self.units = str(name), u
        self.title = title
        self.outlines, self.cuts, self.extra, self.refs = [], [], [], []
        self.dims, self.notes, self.labels = [], [], []

    # ---------- numbers as they're written on the drawing ----------

    def fmt(self, v):
        if self.units == "in":
            return f'{v:.3f}"'
        s = f"{v:.2f}".rstrip("0").rstrip(".")
        return f"{s} {self.units}"

    # ---------- geometry ----------

    def rect(self, w, h, r=0, center=(0, 0)):
        """Rectangular outline w x h with corner radius r, centred on `center`."""
        cx, cy = _pt(center)
        self.outlines.append(_Shape("poly", _rounded_rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, r), info=f"{w} x {h}"))
        self._corner_r = r
        return self

    def disc(self, dia, center=(0, 0)):
        """Round outline."""
        self.outlines.append(_Shape("circle", center=_pt(center), r=dia / 2))
        return self

    def outline(self, points):
        """Any outline: a list of (x, y) or (x, y, bulge) vertices, closed automatically."""
        self.outlines.append(_Shape("poly", [tuple(p) for p in points]))
        return self

    def hole(self, center, dia):
        """A round hole. Returns its centre."""
        c = _pt(center)
        self.cuts.append(_Shape("circle", center=c, r=dia / 2))
        return c

    def holes(self, centers, dia):
        return [self.hole(c, dia) for c in centers]

    def bolt_circle(self, dia, count, hole_dia, start=0, center=(0, 0), ref=True):
        """`count` holes evenly spaced on a circle of diameter `dia`, the first at `start` degrees. Returns the centres."""
        cx, cy = _pt(center)
        out = []
        for i in range(int(count)):
            a = math.radians(start + 360 * i / count)
            out.append(self.hole((cx + dia / 2 * math.cos(a), cy + dia / 2 * math.sin(a)), hole_dia))
        if ref:
            self.ref_circle((cx, cy), dia)
        return out

    def slot(self, p1, p2, width):
        """A slot (obround) whose end arcs are centred on p1 and p2."""
        (x1, y1), (x2, y2) = _pt(p1), _pt(p2)
        L = math.hypot(x2 - x1, y2 - y1)
        if L < 1e-12:
            self.hole(p1, width)
            return
        ux, uy = (x2 - x1) / L, (y2 - y1) / L
        nx, ny, h = -uy, ux, width / 2
        verts = [(x1 - nx * h, y1 - ny * h, 0), (x2 - nx * h, y2 - ny * h, 1), (x2 + nx * h, y2 + ny * h, 0), (x1 + nx * h, y1 + ny * h, 1)]
        self.cuts.append(_Shape("poly", verts, info=f"slot {self.fmt(width)} wide from ({x1:.4g}, {y1:.4g}) to ({x2:.4g}, {y2:.4g})"))

    def cutout(self, points):
        """An inner cutout: (x, y) or (x, y, bulge) vertices."""
        self.cuts.append(_Shape("poly", [tuple(p) for p in points]))

    def cutout_rect(self, w, h, r=0, center=(0, 0)):
        cx, cy = _pt(center)
        self.cuts.append(_Shape("poly", _rounded_rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, r), info=f"{w} x {h} cutout at ({cx:.4g}, {cy:.4g})"))

    def line(self, p1, p2):
        """An extra line that is part of the part (a bend line, an engraving)."""
        self.extra.append(("line", _pt(p1), _pt(p2)))

    def arc(self, center, r, start, end):
        self.extra.append(("arc", _pt(center), float(r), float(start), float(end)))

    def ref_circle(self, center, dia):
        """A dashed construction circle (a bolt circle): shown, and on the DXF's REFERENCE layer, never cut."""
        c = _pt(center)
        if not any(r[0] == "circle" and math.dist(r[1], c) < 1e-6 and abs(r[2] - dia / 2) < 1e-6 for r in self.refs):
            self.refs.append(("circle", c, dia / 2))

    def ref_line(self, p1, p2):
        self.refs.append(("line", _pt(p1), _pt(p2)))

    # ---------- dimensions and text ----------

    def overall(self):
        """Overall width (below) and height (left) of the outline."""
        x0, y0, x1, y1 = self._bounds(self.outlines or None)
        self.dims.append(("lin", (x0, y0), (x1, y0), "below", None))
        self.dims.append(("lin", (x0, y0), (x0, y1), "left", None))
        return self

    def dim(self, p1, p2, side=None, text=None):
        """A dimension between two points. side "below"/"above" measures across (x), "left"/"right" measures up (y);
        left out, a level pair goes below, a plumb pair goes left, and anything else is measured along the line."""
        p1, p2 = _pt(p1), _pt(p2)
        if side is None:
            side = "below" if abs(p1[1] - p2[1]) < 1e-9 else "left" if abs(p1[0] - p2[0]) < 1e-9 else "aligned"
        if side not in ("below", "above", "left", "right", "aligned"):
            raise ValueError('side is "below", "above", "left", "right" or "aligned"')
        self.dims.append(("lin", p1, p2, side, text))

    def dia(self, center, text=None, angle=None):
        """A diameter callout with a leader, for the hole at `center` (text defaults to its size). Left out, the angle
        is picked so the leader and text stay clear of other holes."""
        c = _pt(center)
        hole = min((s for s in self.cuts + self.outlines if s.kind == "circle"), key=lambda s: math.dist(s.center, c), default=None)
        if hole is None:
            raise ValueError("no round hole there")
        self.dims.append(("dia", hole.center, hole.r, angle, text or f"Ø{self.fmt(2 * hole.r)}"))

    def radius(self, center, r, angle=None, text=None):
        """A radius callout: an arc of radius r about `center` (a rounded corner's centre), labelled at `angle`."""
        self.dims.append(("rad", _pt(center), float(r), angle, text or f"R{self.fmt(r)}"))

    def _callouts(self, gap):
        """Angle and leader length for each diameter/radius callout: the first try whose leader and text box miss
        every other hole and the callouts placed before it."""
        from shapely.geometry import LineString, box as sbox

        x0, y0, x1, y1 = self._bounds()
        per_pt = max(x1 - x0, y1 - y0, 1e-9) * 1.45 / 576  # drawing units per point at the saved size
        placed, out = [], {}
        for i, d in enumerate(self.dims):
            if d[0] not in ("dia", "rad"):
                continue
            _, c, r, angle, text = d
            tw, th = (len(text) * 6.4 + 4) * per_pt, 15 * per_pt
            others = [s.geom().buffer(gap * 0.08) for s in self.cuts if not (s.kind == "circle" and math.dist(s.center, c) < 1e-9)]
            lengths = (0.9, 1.6, 2.4, 3.4, 4.6)
            if angle is not None:
                angles = (angle,)
            else:
                # Away from the middle of the part first, then turning further round either way.
                mx, my = (x0 + x1) / 2, (y0 + y1) / 2
                out_a = math.degrees(math.atan2(c[1] - my, c[0] - mx)) if math.dist(c, (mx, my)) > 1e-9 else 45
                angles = [out_a] + [out_a + sgn * k for k in (20, 45, 70, 90, 120, 150) for sgn in (1, -1)] + [out_a + 180]
            # The least overlap wins: text over a hole counts most, a leader crossing one less, a long leader a little.
            choice, best = (angles[0], lengths[0]), None
            for L in lengths:
                for a in angles:
                    t = math.radians(a)
                    tip = (c[0] + r * math.cos(t), c[1] + r * math.sin(t))
                    elbow = (c[0] + (r + gap * L) * math.cos(t), c[1] + (r + gap * L) * math.sin(t))
                    tx = elbow[0] + (gap * 0.25 if math.cos(t) >= 0 else -gap * 0.25 - tw)
                    tbox = sbox(tx, elbow[1] - th / 2, tx + tw, elbow[1] + th / 2)
                    lead = LineString([tip, elbow])
                    score = sum(tbox.intersection(o).area for o in others + placed) * 10 + sum(lead.intersection(o).length for o in others) * gap + L * gap * gap * 0.05
                    if best is None or score < best - 1e-12:
                        choice, best = (a, L), score
                if best is not None and best <= L * gap * gap * 0.05 + 1e-9:
                    break  # nothing in the way at this length
            a, L = choice
            t = math.radians(a)
            elbow = (c[0] + (r + gap * L) * math.cos(t), c[1] + (r + gap * L) * math.sin(t))
            tx = elbow[0] + (gap * 0.25 if math.cos(t) >= 0 else -gap * 0.25 - tw)
            placed.append(sbox(tx, elbow[1] - th / 2, tx + tw, elbow[1] + th / 2))
            out[i] = choice
        return out

    def note(self, text):
        """A line of text above the part."""
        self.notes.append(str(text))

    def label(self, text, at):
        """Text at a point, on a white box."""
        self.labels.append((str(text), _pt(at)))

    # ---------- checks ----------

    def _bounds(self, shapes=None):
        shapes = shapes if shapes is not None else self.outlines + self.cuts
        boxes = [s.bounds() for s in shapes]
        for r in self.refs:
            if r[0] == "circle":
                (x, y), rr = r[1], r[2]
                boxes.append((x - rr, y - rr, x + rr, y + rr))
        for e in self.extra:
            if e[0] == "line":
                boxes.append((min(e[1][0], e[2][0]), min(e[1][1], e[2][1]), max(e[1][0], e[2][0]), max(e[1][1], e[2][1])))
            else:
                (x, y), rr = e[1], e[2]
                boxes.append((x - rr, y - rr, x + rr, y + rr))
        if not boxes:
            return 0.0, 0.0, 1.0, 1.0
        return min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)

    def check(self, quiet=False):
        """Prints the part's size, the holes by size, the thinnest material between holes and to the edge, and any
        PROBLEM (holes overlapping each other or crossing the outline). Returns the numbers as a dict."""
        u = self.fmt
        lines, problems = [], []
        x0, y0, x1, y1 = self._bounds(self.outlines or None)
        lines.append(f"Size: {u(x1 - x0)} wide x {u(y1 - y0)} tall")
        sizes = {}
        for s in self.cuts:
            if s.kind == "circle":
                sizes[round(2 * s.r, 6)] = sizes.get(round(2 * s.r, 6), 0) + 1
        if sizes:
            lines.append("Holes: " + ", ".join(f"{n}x Ø{u(d)}" for d, n in sorted(sizes.items())) + f" ({sum(sizes.values())} in all)")
        other = [s for s in self.cuts if s.kind != "circle"]
        if other:
            lines.append(f"Other cutouts: {len(other)}")
        result = {"width": x1 - x0, "height": y1 - y0, "holes": sum(sizes.values()), "min_web": None, "min_edge": None, "problems": problems}
        geoms = [s.geom() for s in self.cuts]
        best = None
        for i in range(len(geoms)):
            for j in range(i + 1, len(geoms)):
                a, b = self.cuts[i], self.cuts[j]
                if a.kind == b.kind == "circle":
                    web = math.dist(a.center, b.center) - a.r - b.r
                elif geoms[i].intersects(geoms[j]):
                    web = -geoms[i].intersection(geoms[j]).area ** 0.5
                else:
                    web = geoms[i].distance(geoms[j])
                if web <= 1e-9:
                    problems.append(f"{a.where(u)} and {b.where(u)} overlap or touch")
                if best is None or web < best[0]:
                    best = (web, a, b)
        if best:
            result["min_web"] = best[0]
            lines.append(f"Thinnest material between holes: {u(best[0])} ({best[1].where(u)} and {best[2].where(u)})")
        if self.outlines:
            from shapely.ops import unary_union

            part = unary_union([s.geom() for s in self.outlines])
            edge = None
            for s, g in zip(self.cuts, geoms):
                if not part.contains(g):
                    problems.append(f"{s.where(u)} crosses or lies outside the outline")
                    continue
                m = part.boundary.distance(g)
                if edge is None or m < edge[0]:
                    edge = (m, s)
            if edge:
                result["min_edge"] = edge[0]
                lines.append(f"Thinnest material to the outside edge: {u(edge[0])} ({edge[1].where(u)})")
        shown = [f"PROBLEM: {p}" for p in problems[:8]] + ([f"PROBLEM: and {len(problems) - 8} more like these"] if len(problems) > 8 else [])
        lines += shown or ["OK: no holes overlap, and every hole is inside the outline."]
        if not quiet:
            print("\n".join(lines))
        return result

    # ---------- output ----------

    def save(self, png=True, dxf=True, svg=False, dxf_dims=True):
        """Writes <name>.png (and .svg) to look at and <name>.dxf to cut from. Prints what it wrote."""
        written = []
        if png or svg:
            fig = self._figure()
            if png:
                fig.savefig(f"{self.name}.png", dpi=150, bbox_inches="tight", pad_inches=0.25, facecolor="white")
                written.append(f"{self.name}.png")
            if svg:
                fig.savefig(f"{self.name}.svg", bbox_inches="tight", pad_inches=0.25, facecolor="white")
                written.append(f"{self.name}.svg")
            import matplotlib.pyplot as plt

            plt.close(fig)
        if dxf:
            self._dxf(f"{self.name}.dxf", dxf_dims)
            written.append(f"{self.name}.dxf")
        print("Saved " + ", ".join(written))
        return written

    def _figure(self):
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.patches import Polygon as MplPolygon

        x0, y0, x1, y1 = self._bounds()
        size = max(x1 - x0, y1 - y0, 1e-9)
        gap = size * 0.07
        w, h = x1 - x0, y1 - y0
        long_side = 8.0
        fw = max(4.0, long_side * (w + 4 * gap) / (size + 4 * gap))
        fh = max(3.0, long_side * (h + 4 * gap) / (size + 4 * gap))
        fig = plt.figure(figsize=(fw, fh))
        ax = fig.add_axes([0, 0, 1, 1])
        ax.set_aspect("equal")
        ax.axis("off")
        for s in self.outlines:
            ax.add_patch(MplPolygon(s.points(), closed=True, facecolor=PLATE, edgecolor="#5b6470", lw=1.0, zorder=1))
        for s in self.cuts:
            ax.add_patch(MplPolygon(s.points(), closed=True, facecolor="white", edgecolor=INK, lw=1.5, zorder=3))
        for e in self.extra:
            if e[0] == "line":
                ax.plot([e[1][0], e[2][0]], [e[1][1], e[2][1]], color=INK, lw=1.2, zorder=3)
            else:
                (cx, cy), r, a0, a1 = e[1], e[2], e[3], e[4]
                a1 = a1 if a1 > a0 else a1 + 360
                t = [math.radians(a0 + (a1 - a0) * i / 64) for i in range(65)]
                ax.plot([cx + r * math.cos(a) for a in t], [cy + r * math.sin(a) for a in t], color=INK, lw=1.2, zorder=3)
        for r in self.refs:
            if r[0] == "circle":
                pts = _circle_points(r[1], r[2], 180)
                pts.append(pts[0])
                ax.plot([p[0] for p in pts], [p[1] for p in pts], color=BLUE, lw=0.9, ls=(0, (5, 4)), zorder=2)
            else:
                ax.plot([r[1][0], r[2][0]], [r[1][1], r[2][1]], color=BLUE, lw=0.9, ls=(0, (8, 3, 2, 3)), zorder=2)
        # Dimensions sit outside the part, the shortest nearest it.
        box = dict(facecolor="white", edgecolor="none", pad=1.5)
        reach = {"below": y0, "above": y1, "left": x0, "right": x1}
        order = sorted(range(len(self.dims)), key=lambda i: self._dim_len(self.dims[i]))
        level = {"below": 0, "above": 0, "left": 0, "right": 0}
        callouts = self._callouts(gap)
        for i in order:
            d = self.dims[i]
            if d[0] == "lin":
                _, p1, p2, side, text = d
                if side == "aligned":
                    self._aligned(ax, p1, p2, gap, text, box)
                    continue
                level[side] += 1
                off = gap * (0.6 + 0.9 * level[side])
                if side in ("below", "above"):
                    yd = reach[side] - off if side == "below" else reach[side] + off
                    a, b = (p1[0], yd), (p2[0], yd)
                    value = abs(p2[0] - p1[0])
                    for p, q in ((p1, a), (p2, b)):
                        sgn = -1 if q[1] < p[1] else 1
                        ax.plot([p[0], p[0]], [p[1] + sgn * gap * 0.12, q[1] + sgn * gap * 0.15], color=BLUE, lw=0.9, zorder=4)
                    rot = 0
                else:
                    xd = reach[side] - off if side == "left" else reach[side] + off
                    a, b = (xd, p1[1]), (xd, p2[1])
                    value = abs(p2[1] - p1[1])
                    for p, q in ((p1, a), (p2, b)):
                        sgn = -1 if q[0] < p[0] else 1
                        ax.plot([p[0] + sgn * gap * 0.12, q[0] + sgn * gap * 0.15], [p[1], p[1]], color=BLUE, lw=0.9, zorder=4)
                    rot = 90
                ax.annotate("", xy=a, xytext=b, arrowprops=dict(arrowstyle="<|-|>", color=BLUE, lw=1.0, shrinkA=0, shrinkB=0, mutation_scale=11), zorder=4)
                ax.text((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, text or self.fmt(value), color=BLUE, fontsize=11, ha="center", va="center", rotation=rot, bbox=box, zorder=5)
            else:
                _, c, r, _angle, text = d
                angle, L = callouts[i]
                t = math.radians(angle)
                tip = (c[0] + r * math.cos(t), c[1] + r * math.sin(t))
                elbow = (c[0] + (r + gap * L) * math.cos(t), c[1] + (r + gap * L) * math.sin(t))
                right = math.cos(t) >= 0
                ax.annotate(
                    text, xy=tip, xytext=(elbow[0] + (gap * 0.25 if right else -gap * 0.25), elbow[1]), color=BLUE, fontsize=11,
                    ha="left" if right else "right", va="center", bbox=box, zorder=5,
                    arrowprops=dict(arrowstyle="-|>", color=BLUE, lw=0.9, shrinkA=0, shrinkB=0, mutation_scale=10),
                )
        for text, (x, y) in self.labels:
            ax.text(x, y, text, color=BLUE, fontsize=11, ha="center", va="center", bbox=box, zorder=5)
        top = y1 + gap * (0.6 + 0.9 * level["above"]) + gap * 0.4
        for k, text in enumerate(reversed(self.notes)):
            ax.text((x0 + x1) / 2, top + k * gap * 0.75, text, color=BLUE, fontsize=12, ha="center", va="bottom", zorder=5)
        title = self.title or f"{self.name}.dxf    units: {'inches' if self.units == 'in' else self.units}"
        ax.text((x0 + x1) / 2, top + len(self.notes) * gap * 0.75 + gap * 0.2, title, color=INK, fontsize=15, ha="center", va="bottom", zorder=5)
        pad = gap * (1.5 + 0.9 * max(level.values()))
        ax.set_xlim(x0 - pad, x1 + pad)
        ax.set_ylim(y0 - pad, top + (len(self.notes) + 1.5) * gap)
        return fig

    def _dim_len(self, d):
        if d[0] != "lin":
            return 0
        _, p1, p2, side, _ = d
        return abs(p2[0] - p1[0]) if side in ("below", "above") else abs(p2[1] - p1[1]) if side in ("left", "right") else math.dist(p1, p2)

    def _aligned(self, ax, p1, p2, gap, text, box):
        L = math.dist(p1, p2)
        if L < 1e-12:
            return
        nx, ny = -(p2[1] - p1[1]) / L, (p2[0] - p1[0]) / L
        off = gap * 0.8
        a = (p1[0] + nx * off, p1[1] + ny * off)
        b = (p2[0] + nx * off, p2[1] + ny * off)
        for p, q in ((p1, a), (p2, b)):
            ax.plot([p[0] + nx * gap * 0.1, q[0] + nx * gap * 0.15], [p[1] + ny * gap * 0.1, q[1] + ny * gap * 0.15], color=BLUE, lw=0.9, zorder=4)
        ax.annotate("", xy=a, xytext=b, arrowprops=dict(arrowstyle="<|-|>", color=BLUE, lw=1.0, shrinkA=0, shrinkB=0, mutation_scale=11), zorder=4)
        rot = math.degrees(math.atan2(p2[1] - p1[1], p2[0] - p1[0]))
        rot = rot - 180 if rot > 90 else rot + 180 if rot < -90 else rot
        ax.text((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, text or self.fmt(L), color=BLUE, fontsize=11, ha="center", va="center", rotation=rot, rotation_mode="anchor", bbox=box, zorder=5)

    def _dxf(self, path, dims):
        import ezdxf
        from ezdxf import units as dxfunits

        doc = ezdxf.new("R2010", setup=True)
        doc.units = {"in": dxfunits.IN, "mm": dxfunits.MM, "cm": dxfunits.CM}[self.units]
        doc.header["$MEASUREMENT"] = 0 if self.units == "in" else 1
        doc.layers.add("CUT", color=7)
        doc.layers.add("REFERENCE", color=5, linetype="DASHED")
        doc.layers.add("DIMENSIONS", color=5)
        doc.layers.add("NOTES", color=5)
        x0, y0, x1, y1 = self._bounds()
        size = max(x1 - x0, y1 - y0, 1e-9)
        doc.header["$LTSCALE"] = size / 40
        msp = doc.modelspace()
        for s in self.outlines + self.cuts:
            if s.kind == "circle":
                msp.add_circle(s.center, s.r, dxfattribs={"layer": "CUT"})
            else:
                msp.add_lwpolyline([(v[0], v[1], v[2] if len(v) > 2 else 0) for v in s.verts], format="xyb", close=True, dxfattribs={"layer": "CUT"})
        for e in self.extra:
            if e[0] == "line":
                msp.add_line(e[1], e[2], dxfattribs={"layer": "CUT"})
            else:
                msp.add_arc(e[1], e[2], e[3], e[4], dxfattribs={"layer": "CUT"})
        for r in self.refs:
            if r[0] == "circle":
                msp.add_circle(r[1], r[2], dxfattribs={"layer": "REFERENCE"})
            else:
                msp.add_line(r[1], r[2], dxfattribs={"layer": "REFERENCE"})
        if dims:
            th = size * 0.025
            style = {"dimtxt": th, "dimasz": th * 0.8, "dimexe": th * 0.5, "dimexo": th * 0.4, "dimgap": th * 0.3, "dimdec": 3 if self.units == "in" else 2, "dimtad": 1}
            if self.units == "in":
                style["dimpost"] = '<>"'
            gap = size * 0.07
            reach = {"below": y0, "above": y1, "left": x0, "right": x1}
            level = {"below": 0, "above": 0, "left": 0, "right": 0}
            callouts = self._callouts(gap)
            for i in sorted(range(len(self.dims)), key=lambda i: self._dim_len(self.dims[i])):
                d = self.dims[i]
                try:
                    if d[0] == "lin":
                        _, p1, p2, side, text = d
                        extra = {"text": text} if text else {}
                        if side == "aligned":
                            msp.add_aligned_dim(p1=p1, p2=p2, distance=gap * 0.8, override=style, dxfattribs={"layer": "DIMENSIONS"}, **extra).render()
                            continue
                        level[side] += 1
                        off = gap * (0.6 + 0.9 * level[side])
                        if side in ("below", "above"):
                            base = (p1[0], reach[side] - off if side == "below" else reach[side] + off)
                            angle = 0
                        else:
                            base = (reach[side] - off if side == "left" else reach[side] + off, p1[1])
                            angle = 90
                        msp.add_linear_dim(base=base, p1=p1, p2=p2, angle=angle, override=style, dxfattribs={"layer": "DIMENSIONS"}, **extra).render()
                    elif d[0] == "dia":
                        _, c, r, _a, text = d
                        angle = callouts[i][0]
                        msp.add_diameter_dim(center=c, radius=r, angle=angle, text=text, override=style, dxfattribs={"layer": "DIMENSIONS"}).render()
                    else:
                        _, c, r, _a, text = d
                        angle = callouts[i][0]
                        msp.add_radius_dim(center=c, radius=r, angle=angle, text=text, override=style, dxfattribs={"layer": "DIMENSIONS"}).render()
                except Exception as e:  # a dimension ezdxf can't build shouldn't cost the whole file
                    print(f"(left one dimension out of the DXF: {e})")
            top = y1 + gap * (1.2 + 0.9 * level["above"])
            for k, text in enumerate(reversed(self.notes)):
                msp.add_text(text, height=th, dxfattribs={"layer": "NOTES"}).set_placement((x0, top + k * th * 1.8))
        doc.saveas(path)


# ---------- reading an existing DXF ----------

_UNIT_NAMES = {0: "unitless", 1: "inches", 2: "feet", 4: "mm", 5: "cm", 6: "m"}
_NOT_CUT = __import__("re").compile(r"^(ref|reference|center|centre|centerline|construction|constr|defpoints|dim|dims|dimension|dimensions|note|notes|text|title|border)", __import__("re").I)


def load_dxf(path, name=None):
    """A Drawing from a DXF's lines, arcs, circles and polylines (the largest closed shape becomes the outline).
    Returns (drawing, skipped) where skipped counts entities of other kinds by type."""
    import ezdxf

    doc = ezdxf.readfile(path)
    code = doc.header.get("$INSUNITS", 0)
    units = {1: "in", 4: "mm", 5: "cm"}.get(code, "mm")
    d = Drawing(name or os.path.splitext(os.path.basename(path))[0], units=units)
    closed, skipped = [], {}

    def construction(e):
        """Dashed or centre-line geometry, or anything on a reference, dimension or notes layer: not part of the cut."""
        layer = e.dxf.layer
        if _NOT_CUT.match(layer):
            return True
        lt = (e.dxf.get("linetype", "BYLAYER") or "BYLAYER").upper()
        if lt == "BYLAYER" and layer in doc.layers:
            lt = (doc.layers.get(layer).dxf.get("linetype", "CONTINUOUS") or "CONTINUOUS").upper()
        return lt not in ("CONTINUOUS", "BYLAYER", "BYBLOCK")

    for e in doc.modelspace():
        t = e.dxftype()
        if t in ("CIRCLE", "LINE") and construction(e):
            if t == "CIRCLE":
                d.refs.append(("circle", (e.dxf.center.x, e.dxf.center.y), e.dxf.radius))
            else:
                d.refs.append(("line", (e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)))
            continue
        if t in ("LWPOLYLINE", "ARC") and construction(e):
            continue
        if t == "CIRCLE":
            closed.append(_Shape("circle", center=(e.dxf.center.x, e.dxf.center.y), r=e.dxf.radius))
        elif t == "LWPOLYLINE":
            verts = [(x, y, b) for x, y, _s, _e, b in e.get_points("xyseb")]
            if e.closed or (len(verts) > 2 and math.dist(verts[0][:2], verts[-1][:2]) < 1e-9):
                closed.append(_Shape("poly", verts))
            else:
                for a, b in zip(verts, verts[1:]):
                    d.extra.append(("line", a[:2], b[:2]))
        elif t == "LINE":
            d.extra.append(("line", (e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)))
        elif t == "ARC":
            d.extra.append(("arc", (e.dxf.center.x, e.dxf.center.y), e.dxf.radius, e.dxf.start_angle, e.dxf.end_angle))
        elif t in ("DIMENSION", "TEXT", "MTEXT", "POINT"):
            continue
        else:
            skipped[t] = skipped.get(t, 0) + 1
    if closed:
        def area(s):
            x0, y0, x1, y1 = s.bounds()
            return (x1 - x0) * (y1 - y0)

        outer = max(closed, key=area)
        d.outlines.append(outer)
        d.cuts += [s for s in closed if s is not outer]
    return d, skipped


def _patterns(d):
    """Holes grouped on circles about the outline's centre ("6x Ø0.750" on a Ø3.000" circle, every 60° from 0°"),
    each such circle also drawn dashed. Holes that form no circle of three or more aren't described."""
    x0, y0, x1, y1 = d._bounds(d.outlines or None)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    groups = {}
    for s in d.cuts:
        if s.kind == "circle":
            key = (round(math.dist(s.center, (cx, cy)), 4), round(2 * s.r, 6))
            groups.setdefault(key, []).append(math.degrees(math.atan2(s.center[1] - cy, s.center[0] - cx)) % 360)
    out = []
    for (rr, hd), angles in sorted(groups.items()):
        n = len(angles)
        if rr < 1e-4:
            out.append(f"{n}x Ø{d.fmt(hd)} at the centre")
            continue
        if n < 3:
            continue
        step = 360 / n
        start = min(a % step for a in angles)
        if step - start < 0.01:
            start = 0.0
        even = all(min((a - start) % step, step - (a - start) % step) < 0.01 for a in angles)
        spacing = f", every {step:g}° from {round(start, 3):g}°" if even else ", unevenly spaced"
        out.append(f"{n}x Ø{d.fmt(hd)} on a Ø{d.fmt(2 * rr)} circle{spacing}")
        d.ref_circle((cx, cy), 2 * rr)
    return out


def show_dxf(path, png=None):
    """Checks a DXF and draws it: prints its version, units, size, what it contains (holes grouped by size) and any
    problem, and saves a PNG with its overall dimensions (default: the DXF's name with .png)."""
    import ezdxf
    from ezdxf import bbox

    try:
        doc = ezdxf.readfile(path)
    except ezdxf.DXFStructureError:
        from ezdxf import recover

        doc, _ = recover.readfile(path)
        print("The file is damaged; read it in recovery mode.")
    auditor = doc.audit()
    msp = doc.modelspace()
    code = doc.header.get("$INSUNITS", 0)
    print(f"{os.path.basename(path)}: DXF {doc.dxfversion} ({doc.acad_release}), units: {_UNIT_NAMES.get(code, code)}")
    if auditor.has_errors:
        print(f"PROBLEM: {len(auditor.errors)} structural errors ({auditor.errors[0].message if auditor.errors else ''})")
    counts, layers = {}, {}
    for e in msp:
        counts[e.dxftype()] = counts.get(e.dxftype(), 0) + 1
        layers[e.dxf.layer] = layers.get(e.dxf.layer, 0) + 1
    print("Entities: " + ", ".join(f"{n} {t}" for t, n in sorted(counts.items())))
    print("Layers: " + ", ".join(f"{k} ({n})" for k, n in sorted(layers.items())))
    ext = bbox.extents(msp)
    if ext.has_data:
        print(f"Extents: x {ext.extmin.x:.4f} to {ext.extmax.x:.4f}, y {ext.extmin.y:.4f} to {ext.extmax.y:.4f} ({ext.size.x:.4f} x {ext.size.y:.4f})")
    for e in msp.query("LWPOLYLINE"):
        if (e.dxf.get("const_width", 0) or 0) > 0 or any(s or w for _x, _y, s, w in e.get_points("xyse")):
            print(f"NOTE: a polyline on layer {e.dxf.layer} has a line width; some viewers draw it as a thick band, and some cutters trace both edges.")
            break
    d, skipped = load_dxf(path)
    if skipped:
        print("Not drawn below (shown only in a CAD program): " + ", ".join(f"{n} {t}" for t, n in skipped.items()))
    d.overall()
    sizes = {}
    for s in d.cuts:
        if s.kind == "circle":
            sizes[round(2 * s.r, 6)] = sizes.get(round(2 * s.r, 6), 0) + 1
    if sizes:
        d.note("  ·  ".join(f"{n}x Ø{d.fmt(dia_)} hole{'s' if n > 1 else ''}" for dia_, n in sorted(sizes.items())))
    rings = _patterns(d)
    if rings:
        print("Hole pattern: " + "; ".join(rings) + ".")
        on_circles = [r.split(", every")[0].split(", unevenly")[0] for r in rings if "circle" in r]
        if on_circles:
            d.note("  |  ".join(on_circles))
    d.check()
    out = png or os.path.splitext(os.path.basename(path))[0] + ".png"
    fig = d._figure()
    fig.savefig(out, dpi=150, bbox_inches="tight", pad_inches=0.25, facecolor="white")
    import matplotlib.pyplot as plt

    plt.close(fig)
    print(f"Saved {out}")
    return d
