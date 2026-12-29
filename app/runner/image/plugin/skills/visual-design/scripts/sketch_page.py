"""Draws an HTML page with Pillow, because the runner has no browser. Used by preview.py and check_page.py.

It lays out what one-file pages are made of (blocks, grid, flex rows, tables, wrapped text, SVG shapes and text) from
the page's own CSS. Fonts are stand-ins and scripts don't run, so this shows layout, weight and emptiness, not the
final pixels. Anything it can't place is drawn where a plain block would go.
"""
from __future__ import annotations

import base64
import io
import math
import re
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
TASTE = HERE.parents[1] / "design-taste" / "scripts"
if not (TASTE / "markup.py").is_file():
    raise SystemExit(f"ERROR: the design-taste skill isn't beside this one ({TASTE}). Its scripts are needed here.")
sys.path[:0] = [str(HERE), str(TASTE)]
from markup import INHERITED, Doc, Node, lengths, over, parse_color  # noqa: E402
from measure import font, width  # noqa: E402

INLINE = {"span", "b", "strong", "em", "i", "small", "a", "code", "br", "sup", "sub", "label", "time", "abbr", "mark", "u"}
SKIP = {"head", "style", "script", "title", "meta", "link", "template", "desc", "defs"}


def _picture(value: str):
    """The picture inside a data URI, or None."""
    m = re.search(r"data:image/(?:png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)", value)
    if not m:
        return None
    try:
        return Image.open(io.BytesIO(base64.b64decode(m.group(1)))).convert("RGBA")
    except (ValueError, OSError):
        return None


def _side(css, prop, side, up) -> float:
    v = css.get(f"{prop}-{side}")
    if v is None:
        parts = re.findall(r"auto|calc\([^)]*\)|[-\w.%]+", css.get(prop, ""))
        if not parts:
            return 0.0
        i = {"top": 0, "right": 1, "bottom": 2, "left": 3}[side]
        v = (parts * 4)[:4][i] if len(parts) in (1, 2, 4) else [parts[0], parts[1], parts[2], parts[1]][i]
    return _len(v, up, float(css["font-size"][:-2])) or 0.0


def _len(v, up=0.0, em=16.0):
    m = re.fullmatch(r"\s*(-?[\d.]+)(px|rem|em|%|vw|ch)?\s*", v or "")
    if not m or (m.group(2) is None and float(m.group(1)) != 0):
        return None
    return float(m.group(1)) * {"px": 1, None: 1, "rem": 16, "em": em, "%": up / 100, "vw": 13.6, "ch": em * 0.5}[m.group(2)]


class Page:
    """boxes: {node: (x, y, w, h)}. ops: what to paint, in order. holes and spills are read by check_page.py."""

    def __init__(self, raw: str, w: int = 1360):
        self.doc, self.w = Doc(raw), w
        self.boxes, self.ops, self.spills, self.labels = {}, [], [], []
        body = next((n for n in self.doc.nodes if n.tag in ("body", "svg")), self.doc.root)
        self.h = max(40.0, self.block(body, 0, 0, w))

    # ------------------------------------------------------------------------------------------------ text
    def face(self, css):
        fam = css.get("font-family", "").lower()
        name = "Liberation Mono" if re.match(r"[\"']?(ui-)?mono|.*(mono|menlo|consolas|courier)", fam) else \
            "Liberation Serif" if re.search(r"(?<!sans-)serif|iowan|charter|georgia|cambria|palatino|times|garamond|playfair", fam.replace("sans-serif", "")) else "Liberation Sans"
        wt = css.get("font-weight", "400")
        return name, wt in ("bold", "bolder") or (wt.isdigit() and int(wt) >= 600)

    def runs(self, node):
        """[(word or "\\n", css, node)] of an element's inline content."""
        out = []
        for k in node.kids:
            if isinstance(k, str):
                css = self.doc.css(node)
                t = k.upper() if css.get("text-transform") == "uppercase" else k
                out += [(w, css, node) for w in re.findall(r"\S+|\s+", t)]
            elif k.tag == "br":
                out.append(("\n", self.doc.css(k), k))
            elif k.tag not in SKIP:
                css = self.doc.css(k)
                if css.get("display") == "none":
                    continue
                if not k.words() and "width" in css:
                    out.append((" " * 6, css, k))
                out += self.runs(k)
        return out

    def flow(self, runs, w, nowrap=False):
        """Lines of (x, word, css): greedy wrap at spaces."""
        lines, cur, x = [], [], 0.0
        for word, css, node in runs:
            if word == "\n":
                lines.append(cur)
                cur, x = [], 0.0
                continue
            fam, bold = self.face(css)
            size = float(css["font-size"][:-2])
            ww = width(" " if word.isspace() else word, size, fam, bold)
            if word.isspace() and len(word) < 6:
                x += ww if cur else 0
                continue
            if cur and x + ww > w + 0.5 and not nowrap:
                lines.append(cur)
                cur, x = [], 0.0
            cur.append((x, word, css, ww, node))
            x += ww
        return [ln for ln in lines + [cur] if ln]

    def inline(self, node, runs, x, y, w):
        css = self.doc.css(node)
        nowrap = css.get("white-space") == "nowrap"
        lines = self.flow(runs, w, nowrap)
        yy = y
        for ln in lines:
            size = max(float(c["font-size"][:-2]) for _, _, c, _, _ in ln)
            lh = css.get("line-height", "1.4")
            m = re.fullmatch(r"([\d.]+)(px|%)?", lh)
            high = size * 1.4 if not m else float(m.group(1)) if m.group(2) == "px" else size * float(m.group(1)) / (100 if m.group(2) else 1)
            used = ln[-1][0] + ln[-1][3]
            dx = {"right": w - used, "end": w - used, "center": (w - used) / 2}.get(css.get("text-align", ""), 0)
            if used > w + 2 and node.words():
                self.spills.append((node, used, w))
            for wx, word, c, _, n in ln:
                s = float(c["font-size"][:-2])
                self.ops.append(("text", x + dx + wx, yy + (high - s * 1.15) / 2 + (size - s) * 0.8, word, s, self.face(c), parse_color(c.get("color")) or (0, 0, 0, 1)))
            yy += high
        return yy - y

    def natural(self, node) -> float:
        """How wide an element wants to be on one line."""
        css = self.doc.css(node)
        if node.tag == "svg":
            return _len(css.get("width") or node.attrs.get("width"), 0) or 0.0
        if node.tag in ("input", "select", "textarea"):
            return 0.0 if node.attrs.get("type") == "hidden" else 160.0
        pad = _side(css, "padding", "left", 0) + _side(css, "padding", "right", 0)
        fixed = _len(css.get("width"), 0)
        if fixed:
            return fixed + pad
        kids = [k for k in node.elements() if k.tag not in SKIP]
        if css.get("display", "") in ("flex", "inline-flex") and "column" not in css.get("flex-direction", ""):
            return pad + sum(self.natural(k) for k in kids) + self.gap(css)[1] * max(0, len(kids) - 1)
        if any(self.is_block(k) for k in kids):
            return pad + max([self.natural(k) for k in kids] + [0])
        lines = self.flow(self.runs(node), 1e9)
        return pad + max([ln[-1][0] + ln[-1][3] for ln in lines] + [0])

    # ------------------------------------------------------------------------------------------------ boxes
    def is_block(self, n) -> bool:
        d = self.doc.css(n).get("display", "")
        if self.doc.css(n).get("position") in ("absolute", "fixed"):
            return True
        if d in ("block", "grid", "flex", "table", "list-item"):
            return True
        return n.tag not in INLINE and not d.startswith("inline")

    def gap(self, css):
        g = [_len(v) or 0.0 for v in css.get("gap", "0").split()] or [0.0]
        return _len(css.get("row-gap")) or g[0], _len(css.get("column-gap")) or g[-1]

    def block(self, node, x, y, w, high=None) -> float:
        """Lay out node at (x, y) in width w. Returns its height without margins."""
        css = self.doc.css(node)
        em = float(css["font-size"][:-2])
        fixed = _len(css.get("width"), w, em) if node.tag not in ("svg", "table") else None
        mx = _len(css.get("max-width"), w, em)
        bw = min(v for v in (w, fixed, mx) if v is not None)
        if bw < w and re.search(r"\bauto\b", css.get("margin", "") + css.get("margin-left", "")):
            x += (w - bw) / 2
        pl, pr, pt, pb = (_side(css, "padding", s, w) for s in ("left", "right", "top", "bottom"))
        borders = {s: (lengths(css.get(f"border-{s}", css.get("border", ""))) or [0])[0] if css.get(f"border-{s}", css.get("border", "0")) not in ("0", "none") else 0
                   for s in ("top", "right", "bottom", "left")}
        at = len(self.ops)
        ix, iy, iw = x + pl + borders["left"], y + pt + borders["top"], bw - pl - pr - borders["left"] - borders["right"]
        if node.tag == "svg":
            inner = self.svg(node, x + pl, y + pt, bw - pl - pr, css) + 0.0
        elif node.tag == "table":
            inner = self.table(node, ix, iy, iw)
        elif node.tag in ("img", "canvas", "video"):
            pic = _picture(node.attrs.get("src", ""))
            iw = min(iw, _len(css.get("width") or node.attrs.get("width"), iw) or (iw if css.get("display") == "block" or not pic else pic.width))
            inner = _len(css.get("height") or node.attrs.get("height"), 0) or iw * (pic.height / pic.width if pic else 0.5)
            self.ops.append(("pic", ix, iy, iw, inner, pic, css.get("object-position", "")) if pic else ("rect", ix, iy, iw, inner, (0.8, 0.8, 0.8, 1), 0))
        elif node.tag in ("input", "select", "textarea"):
            inner = 0.0 if node.attrs.get("type") == "hidden" else 20.0
            if inner:
                self.ops.append(("rect", ix, iy + 8, iw, 4, (0.6, 0.6, 0.6, 1), 2))
                self.ops.append(("rect", ix + iw / 2 - 8, iy + 2, 16, 16, (0.3, 0.3, 0.3, 1), 8))
        elif css.get("display") == "grid":
            inner = self.grid(node, ix, iy, iw, css)
        elif css.get("display") == "flex" and "column" not in css.get("flex-direction", ""):
            inner = self.flexrow(node, ix, iy, iw, css)
        else:
            inner = self.stack(node, ix, iy, iw)
        h = inner + pt + pb + borders["top"] + borders["bottom"]
        low = {"flex-end": 1, "end": 1, "center": .5}.get(css.get("align-items", ""), 0) if css.get("display") in ("flex", "grid") else 0
        spare = (_len(css.get("min-height"), 0) or _len(css.get("height"), 0) or 0) - h
        if low and spare > 0:
            self._drop(node, at, spare * low)
        h = max(h, _len(css.get("min-height"), 0) or 0, _len(css.get("height"), 0) or 0, high or 0)
        self.boxes[node] = (x, y, bw, h)
        back = []
        bg = parse_color(css.get("background-color"))
        if bg and bg[3] > 0:
            back.append(("rect", x, y, bw, h, bg, (lengths(css.get("border-radius")) or [0])[0]))
        behind = _picture(css.get("background-image", "") + css.get("background", ""))
        if behind:
            back.append(("pic", x, y, bw, h, behind, css.get("background-position", css.get("background", "").rpartition(")")[2])))
        for s, bwid in borders.items():
            v = css.get(f"border-{s}", css.get("border", ""))
            c = next((parse_color(p) for p in re.findall(r"#[0-9a-fA-F]+|(?:rgb|hsl)a?\([^)]*\)|\b[a-z]{3,}\b", v) if parse_color(p)), (0, 0, 0, 1))
            if bwid and node.tag not in ("td", "th"):  # table() draws a cell's rules at the row's edge
                box = {"top": (x, y, bw, bwid), "bottom": (x, y + h - bwid, bw, bwid), "left": (x, y, bwid, h), "right": (x + bw - bwid, y, bwid, h)}[s]
                back.append(("rect", *box, c, 0))
        self.ops[at:at] = back
        return h

    def _drop(self, node, at, by):
        """Move everything already laid out inside node down: its container is taller than its content."""
        for i, op in enumerate(self.ops[at:], at):
            self.ops[i] = (op[0], [(a, b + by) for a, b in op[1]], *op[2:]) if op[0] in ("poly", "line") else (*op[:2], op[2] + by, *op[3:])
        inside = set(node.walk())
        for k in inside & set(self.boxes):
            x, y, w, h = self.boxes[k]
            self.boxes[k] = (x, y + by, w, h)
        self.labels = [(r, t, x, y + by, w, s, (f[0], f[1] + by, *f[2:]), c) if r in inside else (r, t, x, y, w, s, f, c)
                       for r, t, x, y, w, s, f, c in self.labels]

    def stack(self, node, x, y, w) -> float:
        yy, prev_m, group = y, 0.0, []

        def flush():
            nonlocal yy, group, prev_m
            if any(not r[0].isspace() for r in group):
                yy += prev_m
                yy += self.inline(node, group, x, yy, w)
                prev_m = 0.0
            group = []
        for k in node.kids:
            if isinstance(k, str) or (k.tag not in SKIP and not self.is_block(k)):
                holder = Node(node.tag, {}, None)
                holder.kids = [k]
                holder._css = self.doc.css(node)
                group += self.runs(holder)
                continue
            if k.tag in SKIP:
                continue
            css = self.doc.css(k)
            if css.get("display") == "none":
                continue
            if css.get("position") in ("absolute", "fixed"):
                self.placed(k, x, y, w, css)
                continue
            flush()
            mt, mb = _side(css, "margin", "top", w), _side(css, "margin", "bottom", w)
            ml, mr = _side(css, "margin", "left", w), _side(css, "margin", "right", w)
            yy += max(prev_m, mt)
            yy += self.block(k, x + ml, yy, w - ml - mr)
            prev_m = mb
        flush()
        return yy + prev_m - y

    def placed(self, k, x, y, w, css):
        """An absolutely placed label (an axis mark): left in % or px, moved by its translateX."""
        nw = self.natural(k)
        m = re.search(r"translateX\((-?[\d.]+)%\)", css.get("transform", ""))
        left = _len(css.get("left"), w)
        if left is None:
            left = w - nw - (_len(css.get("right"), w) or 0)
        self.block(k, x + left + (nw * float(m.group(1)) / 100 if m else 0), y + (_len(css.get("top")) or 0), nw + 1)

    def _row(self, cells, y, align="") -> float:
        """Lay out [(node, x, w)] side by side, stretched to the tallest or centred, as grid and flex rows do."""
        at, sp = len(self.ops), len(self.spills)
        hs = [self.block(n, x, y, w) for n, x, w in cells]
        top = max(hs, default=0)
        if any(h < top - 1 and (align == "center" or self.doc.css(n).get("background-color")) for (n, _, _), h in zip(cells, hs)):
            del self.ops[at:], self.spills[sp:]
            for (n, x, w), h in zip(cells, hs):
                self.block(n, x, y + (top - h) / 2 if align == "center" else y, w, high=None if align == "center" else top)
        for (n, x, w), h in zip(cells, hs):
            self.boxes[n] = (x, y, w, h)  # its own content height: what the row leaves empty shows here
        return top

    def grid(self, node, x, y, w, css) -> float:
        rg, cg = self.gap(css)
        kids = [k for k in node.elements() if k.tag not in SKIP and self.doc.css(k).get("display") != "none"]
        toks = self.tracks(css.get("grid-template-columns", "1fr"), w, cg)
        n = len(toks)
        place, col, rows = [], 0, [[]]
        for k in kids:
            gc = self.doc.css(k).get("grid-column", "")
            m, f = re.search(r"span\s+(\d+)", gc), re.fullmatch(r"\s*(\d+)\s*/\s*(-?\d+)\s*", gc)
            only = re.fullmatch(r"\s*(\d+)\s*", gc)
            sp = min(n, int(m.group(1))) if m else 1
            if f:
                a, b = int(f.group(1)) - 1, int(f.group(2))
                b = n if b < 0 else b - 1
                if col > a:
                    rows.append([])
                col, sp = a, max(1, b - a)
            elif only:
                if col > int(only.group(1)) - 1:
                    rows.append([])
                col = int(only.group(1)) - 1
            if col + sp > n:
                rows.append([])
                col = 0
            rows[-1].append((k, col, sp))
            col += sp
        auto = {i: max([self.natural(k) for r in rows for k, c, s in r if c == i and s == 1] + [0]) for i, t in enumerate(toks) if t == "auto"}
        left = w - cg * (n - 1) - sum(auto.values()) - sum(t for t in toks if isinstance(t, float))
        fr = sum(float(t[:-2]) for t in toks if isinstance(t, str) and t.endswith("fr"))
        ws = [t if isinstance(t, float) else auto[i] if t == "auto" else max(0.0, left) * float(t[:-2]) / fr for i, t in enumerate(toks)]
        if not fr and auto and left > 0:
            ws = [v + (left / len(auto) if i in auto else 0) for i, v in enumerate(ws)]
        yy = y
        for i, r in enumerate(r for r in rows if r):
            yy += rg if i else 0
            yy += self._row([(k, x + sum(ws[:c]) + cg * c, sum(ws[c:c + s]) + cg * (s - 1)) for k, c, s in r], yy, css.get("align-items", ""))
        return yy - y

    def tracks(self, v, w, gap) -> list:
        def one(t):
            t = t.strip()
            m = re.match(r"minmax\(([^,]+),\s*([^)]+)\)", t)
            if m:
                t = m.group(2)
            if t.endswith("fr"):
                return t
            px = _len(t, w)
            return float(px) if px is not None else "auto"
        parts = re.findall(r"repeat\((?:[^()]|\([^()]*\))*\)|minmax\([^)]*\)|[^\s]+", v)
        out = []
        for t in parts:
            m = re.fullmatch(r"repeat\(\s*([\w-]+)\s*,\s*(.+)\)", t)
            if m:
                inner = re.findall(r"minmax\([^)]*\)|[^\s]+", m.group(2))
                if m.group(1).isdigit():
                    cnt = int(m.group(1))
                else:
                    least = _len((re.search(r"([\d.]+(?:px|rem))", m.group(2)) or [None, "200px"])[1]) or 200
                    cnt = max(1, int((w + gap) // (least + gap)))
                out += [one(i) for i in inner] * cnt
            else:
                out.append(one(t))
        return out or ["1fr"]

    def flexrow(self, node, x, y, w, css) -> float:
        rg, cg = self.gap(css)
        kids = []
        for k in node.kids:
            if isinstance(k, str):      # loose text in a flex row is a box of its own
                if k.strip():
                    kids.append(Node("span", {}, node))
                    kids[-1].kids = [k]
                    kids[-1]._css = {p: v for p, v in css.items() if p in INHERITED}
            elif k.tag not in SKIP and self.doc.css(k).get("display") != "none":
                kids.append(k)
        if all(k not in node.kids for k in kids):
            return self.stack(node, x, y, w)
        share = [_len(v, w) if (v := self.doc.css(k).get("width", "")).endswith("%") else None for k in kids]
        want = [s or self.natural(k) or w / len(kids) for s, k in zip(share, kids)]
        grow = [float((re.match(r"[\d.]+", self.doc.css(k).get("flex", self.doc.css(k).get("flex-grow", "0"))) or [0])[0]) for k in kids]
        spare = w - sum(want) - cg * (len(kids) - 1)
        if "wrap" in css.get("flex-wrap", "") + css.get("flex-flow", "") and spare < 0:
            rows, cur, used = [], [], 0.0
            for k, nw in zip(kids, want):
                if cur and used + nw > w:
                    rows.append(cur)
                    cur, used = [], 0.0
                cur.append((k, x + used, min(nw, w)))
                used += nw + cg
            yy = y
            for i, r in enumerate(rows + [cur]):
                yy += (rg if i else 0)
                yy += self._row(r, yy, css.get("align-items", ""))
            return yy - y
        if spare < 0:
            want = [v + spare * v / sum(want) for v in want]
        elif sum(grow):
            want = [v + spare * g / sum(grow) for v, g in zip(want, grow)]
        gapx = cg + (max(0, spare) / (len(kids) - 1) if css.get("justify-content") == "space-between" and len(kids) > 1 and not sum(grow) else 0)
        cells, xx = [], x
        for k, v in zip(kids, want):
            cells.append((k, xx, v + 0.6))
            xx += v + gapx
        return self._row(cells, y, css.get("align-items", ""))

    def table(self, node, x, y, w) -> float:
        rows = [n for n in node.walk() if n.tag == "tr"]
        if not rows:
            return 0.0
        cells = [[c for c in r.elements() if c.tag in ("td", "th")] for r in rows]
        n = max(len(r) for r in cells)
        want = [max([self.natural(r[i]) for r in cells if i < len(r)] + [1]) for i in range(n)]
        s = sum(want)
        ws = [v + (w - s) * v / s for v in want] if s <= w else [max(40.0, v * w / s) for v in want]
        yy = y
        for r, tr in zip(cells, rows):
            h = self._row([(c, x + sum(ws[:i]), ws[i]) for i, c in enumerate(r)], yy)
            self.boxes[tr] = (x, yy, w, h)
            for i, c in enumerate(r):  # a cell's own rules sit at the row's foot
                v = self.doc.css(c).get("border-bottom", "")
                col = next((parse_color(p) for p in re.findall(r"#[0-9a-fA-F]+|(?:rgb|hsl)a?\([^)]*\)", v) if parse_color(p)), None)
                if col:
                    self.ops.append(("rect", x + sum(ws[:i]), yy + h - 1, ws[i], 1, col, 0))
            yy += h
        return yy - y

    # ------------------------------------------------------------------------------------------------ svg
    def svg(self, node, x, y, w, css) -> float:
        vb = [float(v) for v in re.findall(r"-?[\d.]+", node.attrs.get("viewbox", node.attrs.get("viewBox", "")))]
        fw = _len(css.get("width") or node.attrs.get("width"), w)
        fh = _len(css.get("height") or node.attrs.get("height"), 0)
        w = min(w, fw) if fw else w
        if len(vb) != 4:
            vb = [0, 0, w, fh or 150]
        h = fh or w * vb[3] / vb[2]
        sx, sy = w / vb[2], h / vb[3]
        if node.attrs.get("preserveaspectratio", node.attrs.get("preserveAspectRatio")) != "none":
            sx = sy = min(sx, sy)
            x += (w - vb[2] * sx) / 2
        self._shapes(node, x - vb[0] * sx, y - vb[1] * sy, sx, sy, node, (x, y, w, h))
        return h

    def _shapes(self, node, ox, oy, sx, sy, root, frame):
        for n in node.elements():
            a, css = n.attrs, self.doc.css(n)
            if n.tag in SKIP or css.get("display") == "none":
                continue
            f = lambda k, d=0.0: float(re.match(r"-?[\d.]+", a[k]).group(0)) if re.match(r"-?[\d.]+", a.get(k, "")) else d
            nx, ny = ox, oy
            m = re.search(r"translate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+))?", a.get("transform", ""))
            if m:
                nx, ny = ox + float(m.group(1)) * sx, oy + float(m.group(2) or 0) * sy
            alpha = float(re.match(r"[\d.]+", css.get("opacity", a.get("opacity", "1")) or "1").group(0))
            paint = lambda k, d: (lambda c: c and (*c[:3], c[3] * alpha))(parse_color(css.get(k, d)))
            fill, stroke = paint("fill", "#000"), paint("stroke", "none")
            sw = (lengths(css.get("stroke-width")) or [float(css["stroke-width"]) if re.fullmatch(r"[\d.]+", css.get("stroke-width", "")) else 1.0])[0]
            dash = css.get("stroke-dasharray", "none") not in ("none", "")
            P = lambda px, py: (nx + px * sx, ny + py * sy)
            if n.tag == "rect":
                (rx, ry), rw, rh = P(f("x"), f("y")), f("width") * sx, f("height") * sy
                if "%" in a.get("width", ""):
                    rw = frame[2] * f("width") / 100
                if fill and fill[3] > 0:
                    self.ops.append(("rect", rx, ry, rw, rh, fill, f("rx") * sx))
                if stroke:
                    self.ops.append(("line", [(rx, ry), (rx + rw, ry), (rx + rw, ry + rh), (rx, ry + rh), (rx, ry)], stroke, sw, dash))
            elif n.tag == "line" and stroke:
                self.ops.append(("line", [P(f("x1"), f("y1")), P(f("x2"), f("y2"))], stroke, sw, dash))
            elif n.tag in ("polyline", "polygon", "path"):
                pts = self._points(n, a)
                pts = [P(*p) for p in pts]
                if len(pts) > 1:
                    if fill and fill[3] > 0 and (n.tag != "polyline" or "fill" in css):
                        self.ops.append(("poly", pts, fill))
                    if stroke:
                        self.ops.append(("line", pts + (pts[:1] if n.tag == "polygon" else []), stroke, sw, dash))
            elif n.tag in ("circle", "ellipse"):
                (cx, cy), r = P(f("cx"), f("cy")), (f("r") or f("rx")) * min(sx, sy)
                if fill and fill[3] > 0:
                    self.ops.append(("dot", cx, cy, r, fill))
                if stroke:
                    self.ops.append(("line", [(cx + r * math.cos(t / 12 * math.pi), cy + r * math.sin(t / 12 * math.pi)) for t in range(25)], stroke, sw, False))
            elif n.tag == "text":
                size = self.doc.size(n) * sy
                fam, bold = self.face(css)
                yy = f("y")
                spans = [k for k in n.elements() if k.tag == "tspan" and ("y" in k.attrs or "dy" in k.attrs)]
                for t, tx, ty in ([(k.words(), float(re.match(r"-?[\d.]+", k.attrs.get("x", a.get("x", "0"))).group(0)), yy + i * self.doc.size(n) * 1.2) for i, k in enumerate(spans)] or [(n.words(), f("x"), yy)]):
                    if not t:
                        continue
                    wd = width(t, size, fam, bold)
                    px_, py_ = P(tx, ty)
                    px_ -= {"middle": wd / 2, "end": wd}.get(css.get("text-anchor", a.get("text-anchor", "")), 0)
                    if "rotate" not in a.get("transform", ""):
                        self.labels.append((root, t, px_, py_ - size * 0.78, wd, size, frame, fill))
                    self.ops.append(("text", px_, py_ - size * 0.92, t, size, (fam, bold), fill or (0, 0, 0, 1)))
            else:
                self._shapes(n, nx, ny, sx, sy, root, frame)

    @staticmethod
    def _points(n, a) -> list:
        if n.tag != "path":
            v = [float(p) for p in re.findall(r"-?[\d.]+(?:e-?\d+)?", a.get("points", ""))]
            return list(zip(v[::2], v[1::2]))
        out, x, y = [], 0.0, 0.0
        for c, args in re.findall(r"([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)", a.get("d", "")):
            v = [float(p) for p in re.findall(r"-?\d*\.?\d+(?:e-?\d+)?", args)]
            step = {"H": 1, "V": 1, "C": 6, "S": 4, "Q": 4, "A": 7}.get(c.upper(), 2)
            rel = c.islower()
            for i in range(0, len(v) - step + 1, step):
                e = v[i:i + step]
                if c.upper() == "H":
                    x = x + e[0] if rel else e[0]
                elif c.upper() == "V":
                    y = y + e[0] if rel else e[0]
                else:
                    x, y = (x + e[-2], y + e[-1]) if rel else (e[-2], e[-1])
                out.append((x, y))
        return out

    # ------------------------------------------------------------------------------------------------ paint
    def draw(self, text=True):
        """The page as an image: painted at twice the size and scaled down, so small type reads."""
        from PIL import ImageDraw
        K = 2
        img = Image.new("RGB", (self.w * K, (int(self.h) + 1) * K), "white")
        d = ImageDraw.Draw(img)

        def ink(c, x, y):
            if c[3] < 1:
                at = img.getpixel((max(0, min(img.width - 1, int(x))), max(0, min(img.height - 1, int(y)))))
                c = over(c, tuple(v / 255 for v in at))
            return tuple(round(v * 255) for v in c[:3])
        for op in self.ops:
            k = op[0]
            if k == "pic":
                x, y, w, h = (round(v * K) for v in op[1:5])
                if w > 0 and h > 0:
                    pic, scale = op[5], max(w / op[5].width, h / op[5].height)
                    pic = pic.resize((max(w, round(pic.width * scale)), max(h, round(pic.height * scale))))
                    at = lambda room, near, far: 0 if near in op[6] else room if far in op[6] else room // 2
                    cx, cy = at(pic.width - w, "left", "right"), at(pic.height - h, "top", "bottom")
                    pic = pic.crop((cx, cy, cx + w, cy + h))
                    img.paste(pic, (x, y), pic)
            elif k == "text" and not text:
                continue
            elif k == "rect":
                x, y, w, h, c, r = [v * K for v in op[1:5]] + [op[5], op[6] * K]
                if w > 0 and h > 0:
                    box = (x, y, max(x + 1, x + w) - 1, max(y + 1, y + h) - 1)
                    col = ink(c, x + w / 2, y + h / 2)
                    d.rounded_rectangle(box, min(r, w / 2, h / 2), fill=col) if r > 1 else d.rectangle(box, fill=col)
            elif k == "poly":
                pts = [(px * K, py * K) for px, py in op[1]]
                d.polygon(pts, fill=ink(op[2], *pts[0]))
            elif k == "dot":
                x, y, r = (v * K for v in op[1:4])
                d.ellipse((x - r, y - r, x + r, y + r), fill=ink(op[4], x, y))
            elif k == "line":
                pts, wd = [(px * K, py * K) for px, py in op[1]], max(1, round(op[3] * K))
                col = ink(op[2], *pts[0])
                if not op[4]:
                    d.line(pts, fill=col, width=wd, joint="curve")
                    continue
                for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                    n = max(1, int(math.dist((x0, y0), (x1, y1)) / (5 * K)))
                    at = lambda i: (x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n)
                    for i in range(0, n, 2):
                        d.line([at(i), at(i + 1)], fill=col, width=wd)
            elif k == "text":
                _, x, y, t, size, (fam, bold), c = op
                x, y, size = x * K, y * K, max(1, round(size * K))
                f = font(fam, bold, size)
                if any(ch in "▲▼✓→←↑↓✨●" for ch in t):  # the text stand-ins lack these
                    f = font("DejaVu Sans", bold, round(size * 0.9))
                d.text((x, y), t, font=f, fill=ink(c, x, y + size / 2))
        return img.resize((self.w, int(self.h) + 1), Image.LANCZOS)
