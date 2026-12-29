"""deckkit: slide decks on one grid, in one register, with layouts that fill the slide.

    import sys; sys.path.insert(0, "<skill folder>/scripts")
    from deckkit import Deck, hbar, vbar, change_bars, lines, money, compact, pct

Only standard python-pptx parts are written (text boxes, rectangles, ovals, triangles, straight lines, pictures,
tables, notes), so a deck opens in PowerPoint, Keynote, Google Slides and LibreOffice. Big numbers are sized to 88% of
their box and never wrap: another program's font is always a little wider than ours.

Written by Inhouse; sources in the NOTICE beside this skill.
"""
from __future__ import annotations

import os
import re
import sys
import tempfile
from datetime import datetime, timezone

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from lxml import etree  # noqa: E402
from pptx import Presentation  # noqa: E402
from pptx.dml.color import RGBColor  # noqa: E402
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE  # noqa: E402
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN  # noqa: E402
from pptx.oxml.ns import qn  # noqa: E402
from pptx.util import Emu, Inches, Pt  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import chart_clashes, lines as _count, width as _width  # noqa: E402
from palette import WHITE, Palette, contrast  # noqa: E402

SANS, SERIF = "Calibri", "Cambria"        # both ship with Office; the runner measures with same-width stand-ins
CHART_FONTS = ["Carlito", "Calibri", "DejaVu Sans"]
REGISTERS = {"boardroom": SANS, "brand": SANS, "editorial": SERIF}   # the title font

# ---------------------------------------------------------------- grid (inches, 16:9)
SW, SH = 13.333, 7.5
M, G = 0.667, 0.167                       # side margin, gutter
COL = (SW - 2 * M - 11 * G) / 12          # one of 12 columns
TITLE_Y, TITLE_H = 0.5, 1.05              # every content title sits here
BODY_Y, BODY_B = 1.85, 6.6                # content area top and bottom
FOOT_Y, FOOT_H = 6.92, 0.26
_LOOK = {"p": None, "size": 14}           # what the chart helpers draw with; the Deck sets it


def col(i: int) -> float:
    """Left edge of column i (0 to 11), inches."""
    return M + i * (COL + G)


def span(n: int) -> float:
    """Width of n columns with their gutters, inches."""
    return n * COL + (n - 1) * G


def text_width(s: str, size: float, font: str = SANS, bold: bool = False) -> float:
    """Width of one line in inches."""
    return _width(s, size / 72, font, bold)


def line_count(s: str, size: float, w: float, font: str = SANS, bold: bool = False) -> int:
    return _count(s, size / 72, w * 0.96, font, bold)


def balanced_width(s: str, size: float, max_w: float, font: str, bold: bool = True) -> float:
    """The narrowest box that keeps the line count, so a headline breaks into even lines and no word sits alone.
    8% spare is left for a program whose font runs wider."""
    n = line_count(s, size, max_w, font, bold)
    if n == 1:
        return max_w
    w = max_w * 0.45
    while w < max_w and line_count(s, size, w, font, bold) > n:
        w += 0.1
    return min(max_w, w * 1.08)


# ---------------------------------------------------------------- number formats
def money(v: float, sym: str = "€", dec: int = 0) -> str:
    return f"{'−' if v < 0 else ''}{sym}{abs(v):,.{dec}f}"


def compact(v: float, sym: str = "€") -> str:
    """€48.2k, €1.2M: cut, never rounded up (€999,999 is €999.9k, not €1.0M)."""
    a, sign = abs(v), "−" if v < 0 else ""
    for div, suf in ((1e6, "M"), (1e3, "k")):
        if a >= div:
            return f"{sign}{sym}{int(a / div * 10) / 10:g}{suf}"
    return f"{sign}{sym}{a:,.0f}"


def pct(v: float, dec: int = 0, sign: bool = False) -> str:
    """v is a fraction (0.13 is 13%). sign=True writes +13% or −13%."""
    return ("+" if sign and v > 0 else "−" if v < 0 else "") + f"{abs(v) * 100:.{dec}f}%"


# ---------------------------------------------------------------- charts (matplotlib, drawn at the size of their box)
def _c(token: str) -> str:
    if _LOOK["p"] is None:
        raise RuntimeError("make the Deck first: charts are drawn in its palette")
    return _LOOK["p"].light[token]


def chart_png(name: str, w: float, h: float, draw) -> str:
    """Draw a chart at exactly w x h inches, so its text is a true slide size. draw(ax) gets the axes: use hbar, vbar,
    change_bars or lines, or plain matplotlib. Returns a PNG in $TMPDIR; look at it before you trust it."""
    z = _LOOK["size"]
    rc = {"font.family": "sans-serif", "font.sans-serif": CHART_FONTS, "font.size": z, "text.color": _c("ink"),
          "axes.labelcolor": _c("muted"), "axes.edgecolor": _c("prev"), "axes.spines.top": False, "axes.spines.right": False,
          "axes.spines.left": False, "axes.grid": False, "grid.color": _c("line"), "grid.linewidth": 0.8, "axes.axisbelow": True,
          "xtick.color": _c("muted"), "ytick.color": _c("ink"), "xtick.labelsize": z - 1, "ytick.labelsize": z, "ytick.left": False,
          "xtick.bottom": False, "legend.frameon": False, "axes.facecolor": _c("page"), "figure.facecolor": _c("page"),
          "axes.prop_cycle": plt.cycler(color=_LOOK["p"].series(5))}
    with plt.rc_context(rc):
        fig = plt.figure(figsize=(w, h), dpi=200, layout="constrained")
        fig.get_layout_engine().set(w_pad=0.02, h_pad=0.02)
        draw(fig.add_subplot())
        path = os.path.join(os.environ.get("TMPDIR") or tempfile.gettempdir(), f"{re.sub(r'[^a-z0-9-]+', '-', name.lower())}.png")
        for clash in chart_clashes(fig):
            print(f"WARN chart {name}: {clash}")
        fig.savefig(path, dpi=200)
        plt.close(fig)
    return path


def art(name: str, w: float, h: float, draw, ground: str | None = None) -> str:
    """Your own drawing as a PNG: draw(d, W, H) gets a Pillow ImageDraw and the size in px, painted large and scaled down
    so edges are clean. ground: a #RRGGBB behind it, or None for a clear background. Use it to show the thing the deck is
    about (the product, the place, the material), in its real colours, from flat shapes."""
    from PIL import Image, ImageDraw
    W, H = round(w * 400), round(h * 400)
    im = Image.new("RGBA", (W, H), ground or (0, 0, 0, 0))
    draw(ImageDraw.Draw(im), W, H)
    path = os.path.join(os.environ.get("TMPDIR") or tempfile.gettempdir(), f"art-{re.sub(r'[^a-z0-9-]+', '-', name.lower())}.png")
    im.resize((W // 2, H // 2), Image.LANCZOS).save(path)
    return path


def _tones(labels, highlight):
    hi = {highlight} if isinstance(highlight, str) else set(highlight or [])
    return [_c("mark") if not hi or lab in hi else _c("pale") for lab in labels]


def hbar(ax, labels, values, highlight=None, fmt=lambda v: f"{v:,.0f}", sort=True, limit=None):
    """Ranked bars, largest on top, the value at each end. highlight: what the title is about; the rest go pale.
    limit: (value, "Break-even €2.50") draws one line through the bars."""
    pairs = sorted(zip(labels, values), key=lambda p: p[1]) if sort else list(zip(labels, values))[::-1]
    labs, vals = [p[0] for p in pairs], [p[1] for p in pairs]
    if min(vals, default=0) < 0:
        raise ValueError("hbar starts at zero: use change_bars for gains and losses")
    ax.barh(labs, vals, color=_tones(labs, highlight), height=0.6)
    top = max(vals + [limit[0] if limit else 0]) or 1
    for i, v in enumerate(vals):
        ax.text(v + top * 0.012, i, fmt(v), va="center", ha="left", fontweight="bold",
                bbox=dict(facecolor=_c("page"), edgecolor="none", pad=1.5), zorder=4)
    if limit:
        ax.axvline(limit[0], color=_c("ink"), linewidth=1.4, zorder=3)
        ax.annotate(limit[1], (limit[0], 1), xycoords=("data", "axes fraction"), xytext=(5, 0), textcoords="offset points", va="bottom")
    ax.set_xlim(0, top * 1.16)
    ax.xaxis.set_visible(False)
    ax.spines["bottom"].set_visible(False)
    ax.tick_params(axis="y", pad=6)


def vbar(ax, labels, values, highlight=None, fmt=lambda v: f"{v:,.0f}", partial=None, limit=None):
    """Columns in time order, values on top. partial: the label of an unfinished period (outlined, not filled)."""
    bars = ax.bar(labels, values, color=_tones(labels, highlight), width=0.6)
    for lab, b in zip(labels, bars):
        if lab == partial:
            b.set(facecolor=_c("page"), edgecolor=_c("mark"), linestyle="--", linewidth=1.4)
    top = max(list(values) + [limit[0] if limit else 0]) or 1
    for i, v in enumerate(values):
        ax.text(i, v + top * 0.02, fmt(v), ha="center", va="bottom", fontweight="bold")
    if limit:
        ax.axhline(limit[0], color=_c("ink"), linewidth=1.4)
        ax.annotate(limit[1], (1, limit[0]), xycoords=("axes fraction", "data"), xytext=(0, 4), textcoords="offset points", ha="right")
    ax.set_ylim(0, top * 1.14)
    ax.yaxis.set_visible(False)
    ax.tick_params(axis="x", colors=_c("ink"))


def change_bars(ax, labels, deltas, fmt=lambda v: f"{v:+,.0f}", good="up"):
    """Gains and losses from a middle line, biggest gain on top. good: "up", "down" or None says which side is the
    problem colour; the other side stays the normal mark."""
    pairs = sorted(zip(labels, deltas), key=lambda p: p[1])
    labs, vals = [p[0] for p in pairs], [p[1] for p in pairs]
    ax.barh(labs, vals, color=[_c("bad") if good and (v < 0) == (good == "up") else _c("mark") for v in vals], height=0.6)
    size = (max(vals + [0]) - min(vals + [0])) or 1
    for i, v in enumerate(vals):
        ax.text(v + size * (0.012 if v >= 0 else -0.012), i, fmt(v).replace("-", "−"), va="center", ha="left" if v >= 0 else "right", fontweight="bold")
    ax.axvline(0, color=_c("prev"), linewidth=0.9)
    ax.set_xlim(min(vals + [0]) - size * (0.16 if min(vals + [0]) < 0 else 0), max(vals + [0]) + size * 0.16)
    ax.xaxis.set_visible(False)
    ax.spines["bottom"].set_visible(False)


def lines(ax, x, series: dict, highlight=None, fmt=lambda v: f"{v:,.0f}", partial_from=None, limit=None):
    """Lines named at their right end. One highlighted, the others grey and solid. Dashed means one thing only:
    unfinished or projected, from index partial_from."""
    hi, at, ends = highlight or list(series)[0], list(range(len(x))), []
    if len(series) > 5:
        raise ValueError("more than 5 lines: show the top 4 and group the rest as Other")
    for n, y in series.items():
        on = n == hi
        tone = _c("mark") if on else _c("prev") if len(series) == 2 else _c("pale")
        cut = len(at) if partial_from is None else partial_from
        ax.plot(at[:cut], y[:cut], color=tone, linewidth=2.8 if on else 1.8, zorder=3 if on else 2, solid_capstyle="round")
        if cut < len(at):
            ax.plot(at[cut - 1:], y[cut - 1:], color=tone, linewidth=2.8 if on else 1.8, linestyle=(0, (1, 1.6)), zorder=3 if on else 2)
        ax.plot(at[-1:], y[-1:], "o", color=tone, markersize=6, zorder=4)
        ends.append([y[-1], n, on])
    if limit:
        ax.axhline(limit[0], color=_c("ink"), linewidth=1.4)
        ax.annotate(limit[1], (0, limit[0]), xycoords=("axes fraction", "data"), xytext=(2, 4), textcoords="offset points")
    ax.grid(axis="y")
    ax.yaxis.set_major_locator(matplotlib.ticker.MaxNLocator(4))
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: fmt(v)))
    ax.tick_params(axis="y", colors=_c("muted"))
    step = max(1, -(-len(at) // 8))
    ax.set_xticks(at[::step], [str(v) for v in x][::step])
    ax.set_ylim(bottom=0)
    lo, top = ax.get_ylim()
    ends.sort(key=lambda e: e[0])
    gap = (top - lo) * _LOOK["size"] * 1.35 / (ax.figure.get_size_inches()[1] * 72 * 0.85)  # one line of label type
    for i in range(1, len(ends)):
        ends[i][0] = max(ends[i][0], ends[i - 1][0] + gap)
    for yv, n, on in ends:
        ax.annotate(f"{n} {fmt(series[n][-1])}", xy=(1.0, yv), xycoords=("axes fraction", "data"), xytext=(8, 0), textcoords="offset points",
                    va="center", color=_c("ink" if on else "muted"), fontweight="bold" if on else "normal", annotation_clip=False)


# ---------------------------------------------------------------- the deck
LIMITS = {  # words a field holds in a spoken deck; a read-ahead deck gets 1.6 times as many
    "opener title": 8, "opener subtitle": 16, "divider": 4, "claim": 16, "proof": 20, "context": 12, "takeaway": 10, "detail": 40,
    "side": 40, "head": 4, "body": 24, "ask": 10, "note": 24, "title": 18,
}
_UNIT = r"(?:(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*\b|%|€|\$|£|k\b|M\b|EUR|pts?\b|pp\b|units?\b|weeks?\b|days?\b|orders?\b|items?\b|x\b)"


def glue(s: str) -> str:
    """Keep a number with its unit, and a day with its month, on one line (non-breaking spaces)."""
    s = re.sub(rf"(\d)[ ]+({_UNIT})", "\\1\u00a0\\2", s)
    s = re.sub(r"([€$£])[ ]+(\d)", "\\1\u00a0\\2", s)
    return re.sub(r"(\d)[ ]+(to|–|-)[ ]+(\d)", "\\1\u00a0\\2\u00a0\\3", s)


def _rgb(h: str) -> RGBColor:
    return RGBColor.from_string(h.lstrip("#").upper())


def _slide(method):
    """Number warnings by the slide being built, even when they fire before it exists."""
    def wrapped(self, *a, **k):
        if not self._building:
            self._pending = len(self.prs.slides._sldIdLst) + 1
        self._building += 1
        try:
            return method(self, *a, **k)
        finally:
            self._building -= 1
    wrapped.__doc__, wrapped.__name__ = method.__doc__, method.__name__
    return wrapped


class Deck:
    """One deck. palette: the colours from your plan, {"accent": ..., "support": ..., "ink": ..., "ground": ...} (palette.py
    says what each does; accent is the least). register: "boardroom" (reviews: a deep cover in the support colour or a dark
    shade of the accent), "brand" (pitches: the accent itself carries opener and closer), "editorial" (strategy: serif
    titles, the page colour throughout). use: "spoken" (one idea, few words) or "read" (sent ahead: smaller type, fuller
    sentences)."""

    def __init__(self, title: str, brand: str, palette: dict, register: str = "boardroom", use: str = "spoken"):
        if register not in REGISTERS or use not in ("spoken", "read"):
            raise ValueError("register is boardroom, brand or editorial; use is spoken or read")
        self.register, self.brand, self.title, self.use = register, brand, title, use
        self.p = Palette(palette)
        self.display = REGISTERS[register]
        self.k = 1.0 if use == "spoken" else 0.85          # body type in a read-ahead deck is a step smaller
        _LOOK.update(p=self.p, size=14 if use == "spoken" else 12)
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(SW), Inches(SH)
        self.warnings: list[str] = []
        self._kinds: list[str] = []
        self._pending, self._building = 1, 0
        self.title_size = {"boardroom": 30, "brand": 30, "editorial": 32}[register]

    def c(self, token: str) -> str:
        """A palette colour as RRGGBB: ink, muted, line, pale, prev, accent, mark, good, bad, warn, wash."""
        return self.p.light[token].lstrip("#")

    # ---- low-level drawing (use these for a custom slide too)
    @staticmethod
    def _head(box):
        """Mark a headline as the slide's title, so outline view and screen readers find it."""
        etree.SubElement(box._element.find(".//" + qn("p:nvPr")), qn("p:ph"), {"type": "title"})
        return box

    def text(self, slide, x, y, w, h, content, size=18, bold=False, color=None, font=SANS, align="l",
             anchor="t", spacing=1.2, after=0.35, bullets=False):
        """A fixed text box (no autofit). content: a string ("\\n" between paragraphs) or a list of paragraphs;
        a paragraph may be a list of runs (text, {"bold":, "color":, "size":, "font":})."""
        color = color or self.c("ink")
        box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = box.text_frame
        tf.word_wrap, tf.auto_size = True, MSO_AUTO_SIZE.NONE
        tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
        tf.vertical_anchor = {"t": MSO_ANCHOR.TOP, "m": MSO_ANCHOR.MIDDLE, "b": MSO_ANCHOR.BOTTOM}[anchor]
        paras = content.split("\n") if isinstance(content, str) else list(content)
        for i, para in enumerate(paras):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            p.alignment = {"l": PP_ALIGN.LEFT, "c": PP_ALIGN.CENTER, "r": PP_ALIGN.RIGHT}[align]
            p.line_spacing = spacing
            if i < len(paras) - 1:
                p.space_after = Pt(size * after)
            if bullets:
                pPr = p._p.get_or_add_pPr()
                pPr.set("marL", str(Inches(0.28)))
                pPr.set("indent", str(-Inches(0.28)))
                for tag, attrs in (("a:buClr", None), ("a:buFont", {"typeface": "Arial"}), ("a:buChar", {"char": "•"})):
                    el = etree.SubElement(pPr, qn(tag), attrs or {})
                    if tag == "a:buClr":
                        etree.SubElement(el, qn("a:srgbClr"), {"val": self.c("prev")})
            runs = para if isinstance(para, list) else [(para, {})]
            for txt, st in runs:
                r = p.add_run()
                r.text = glue(txt)
                f = r.font
                f.name, f.size = st.get("font", font), Pt(st.get("size", size))
                f.bold = st.get("bold", bold)
                f.color.rgb = _rgb(st.get("color", color))
        return box

    def rect(self, slide, x, y, w, h, fill, shape=MSO_SHAPE.RECTANGLE):
        s = slide.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
        s.fill.solid()
        s.fill.fore_color.rgb = _rgb(fill)
        s.line.fill.background()
        _no_theme_style(s)
        return s

    def line(self, slide, x1, y1, x2, y2, color=None, width=0.75):
        c = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
        c.line.color.rgb = _rgb(color or self.c("line"))
        c.line.width = Pt(width)
        _no_theme_style(c)
        return c

    def picture(self, slide, path, x, y, w, h):
        return slide.shapes.add_picture(path, Inches(x), Inches(y), Inches(w), Inches(h))

    def fill_picture(self, slide, path, x, y, w, h):
        """A picture that fills its box: cropped evenly, never stretched."""
        pic = slide.shapes.add_picture(path, Inches(x), Inches(y))
        have, want = pic.width / pic.height, w / h
        cut = (1 - want / have) / 2 if have > want else (1 - have / want) / 2
        if have > want:
            pic.crop_left = pic.crop_right = cut
        else:
            pic.crop_top = pic.crop_bottom = cut
        pic.left, pic.top, pic.width, pic.height = Inches(x), Inches(y), Inches(w), Inches(h)
        return pic

    def figure(self, slide, x, y, w, h, value, size, color=None, anchor="b"):
        """A display number: shrunk until it takes at most 88% of its box, and set never to wrap."""
        full = text_width(value, size, self.display, True)
        size = min(size, int(size * w * 0.88 / full), int(h * 72 / 1.2)) if full else size
        if size < 28:
            self._warn("number", f"{value} only fits at {size} pt: use compact()")
        box = self.text(slide, x, y, w, h, value, size=size, bold=True, font=self.display, color=color, anchor=anchor, spacing=0.95)
        box.text_frame.word_wrap = False
        return size

    # ---- slide frames
    def _new(self, kind, field=None, notes=None):
        if len(self._kinds) >= 2 and self._kinds[-1] == self._kinds[-2] == kind:
            self._warn(kind, f"third {kind} in a row: change the layout of one")
        self._kinds.append(kind)
        s = self.prs.slides.add_slide(self.prs.slide_layouts[5])
        for ph in list(s.placeholders):       # the headline box below takes the title's place
            ph._element.getparent().remove(ph._element)
        field = field or (None if self.p.ground == WHITE else self.p.ground)
        if field:
            s.background.fill.solid()
            s.background.fill.fore_color.rgb = _rgb(field)
        if notes:
            s.notes_slide.notes_text_frame.text = notes
        return s

    def _warn(self, kind, msg):
        self.warnings.append(f"WARN slide {self._pending} {kind}: {msg}")
        print(self.warnings[-1])

    def _limit(self, kind, field, txt):
        n = len(" ".join(txt).split() if isinstance(txt, (list, tuple)) else (txt or "").split())
        most = round(LIMITS[field] * (1 if self.use == "spoken" else 1.6))
        if n > most:
            self._warn(kind, f"{field}: {n} words, limit {most}. Cut it")

    def _title_h(self, title):
        return 0.5 * line_count(title, self.title_size, span(11), self.display, True)

    def _foot(self, s, source):
        n = len(self.prs.slides._sldIdLst)
        if source:
            self.text(s, M, FOOT_Y, span(9), FOOT_H, source, size=10, color=self.c("muted"), anchor="b")
        self.text(s, col(9), FOOT_Y, span(3), FOOT_H, [[(self.brand, {}), ("    " + str(n), {"color": self.c("ink"), "bold": True})]],
                  size=10, color=self.c("muted"), align="r", anchor="b")

    @_slide
    def content(self, kind, title, source=None, notes=None):
        """A slide on the page colour with the title, source and slide number in their fixed places. Returns the slide."""
        self._limit(kind, "title", title)
        if title.rstrip().endswith("."):
            self._warn(kind, "drop the full stop at the end of the title")
        if line_count(title, self.title_size, span(11), self.display, True) > 2:
            self._warn(kind, "the title takes three lines: cut it to two")
        s = self._new(kind, notes=notes)
        self._head(self.text(s, M, TITLE_Y, balanced_width(title, self.title_size, span(11), self.display), TITLE_H, title,
                  size=self.title_size, bold=True, font=self.display, spacing=1.0))
        self._foot(s, source)
        return s

    def _field(self):
        """(ground, text, softer text) of the opener, divider and closer."""
        if self.register == "editorial":
            return None, self.c("ink"), self.c("muted")
        if self.register == "brand":
            return self.p.field, self.p.on_field, self.p.on_field_soft
        return self.p.deep, *self.p.on(self.p.deep)

    def _cover_ink(self, fg):
        """The editorial cover has no field, so its title carries the main colour."""
        return self.c("accent") if self.register == "editorial" else fg

    # ---- layouts
    @_slide
    def opener(self, title, subtitle, meta=None, picture=None, notes=None):
        """The first slide: a title of 2 to 8 words that already says the point, a subtitle with the number behind it.
        picture: a PNG from art() or the person's own photo, 6.6 x 7.5 in, shown on the right half to the edges. A pitch
        or launch needs one."""
        self._limit("opener", "opener title", title)
        self._limit("opener", "opener subtitle", subtitle)
        field, fg, soft = self._field()
        s = self._new("opener", field=field, notes=notes)
        size, room = (48, 5.7) if picture else (64, span(10))
        if picture:
            self.fill_picture(s, picture, SW - 6.6, 0, 6.6, SH)
        self._head(self.text(s, M, 1.2, balanced_width(title, size, room, self.display), 3.35, title, size=size, bold=True, font=self.display, color=self._cover_ink(fg), anchor="b", spacing=0.95))
        sub = 20 if picture else 24
        self.text(s, M, 4.85, balanced_width(subtitle, sub, 5.5 if picture else span(8), SANS, False), 1.2, subtitle, size=sub, color=soft, spacing=1.15)
        self.text(s, M, 6.45, 5.6 if picture else span(10), 0.4, [[(self.brand, {"bold": True, "color": fg})] + ([("    " + meta, {})] if meta else [])], size=14, color=soft, anchor="b")
        return s

    @_slide
    def divider(self, text, notes=None):
        """A section break in a deck of 12 or more slides. 1 to 4 words."""
        self._limit("divider", "divider", text)
        field, fg, _ = self._field()
        s = self._new("divider", field=field if self.register == "brand" else None, notes=notes)
        self._head(self.text(s, M, 2.6, span(10), 2.0, text, size=60, bold=True, font=self.display, color=fg if self.register == "brand" else self.c("ink"), anchor="m", spacing=0.98))
        return s

    @_slide
    def verdict(self, claim, proof, figures=(), source=None, notes=None):
        """One claim in big type and the line that proves it. figures: up to 3 (value, label) along the bottom."""
        self._limit("verdict", "claim", claim)
        self._limit("verdict", "proof", proof)
        s = self._new("verdict", notes=notes)
        top = 0.7 if figures else 1.3
        head = self._head(self.text(s, M, top, balanced_width(claim, 46, span(11), self.display), 2.6, claim, size=46, bold=True, font=self.display, anchor="b", spacing=1.0))
        head.name = "Claim"  # set bigger and lower than a page title on purpose, so check_deck leaves it out of drift
        self.text(s, M, top + 2.85, span(9), 1.1, proof, size=24 * self.k, color=self.c("muted"), spacing=1.2)
        for i, (v, lab) in enumerate(list(figures)[:3]):
            x, w = col(i * 4), span(4) - 0.2
            self.line(s, x, 4.75, x + w, 4.75, color=self.c("ink"), width=1)
            self.figure(s, x, 4.9, w, 0.95, v, 48)
            self.text(s, x, 5.95, w, 0.65, lab, size=18 * self.k, color=self.c("muted"))
        self._foot(s, source)
        return s

    def _change(self, s, x, y, w, it, size):
        """The change line under a number: a drawn arrow, the size, the baseline. Colour says good or bad, not up or down."""
        if not it.get("delta"):
            if it.get("base"):
                self.text(s, x, y, w, 0.4, it["base"], size=size, color=self.c("muted"))
            return
        good = it.get("good")
        c = self.c("muted" if good is None else "good" if good else "bad")
        tx = x
        if it.get("direction") in ("up", "down"):
            tri = self.rect(s, x, y + 0.1, 0.17, 0.15, c, MSO_SHAPE.ISOSCELES_TRIANGLE)
            tri.rotation = 180 if it["direction"] == "down" else 0
            tx = x + 0.26
        self.text(s, tx, y, w - (tx - x), 0.4, [[(it["delta"], {"bold": True, "color": c}), ("  " + it.get("base", ""), {})]], size=size, color=self.c("muted"))

    @_slide
    def scoreboard(self, title, items, note=None, draw=None, source=None, notes=None):
        """2 to 4 headline numbers. items: dicts with label, value, delta ("8%"), direction ("up", "down"), good (True,
        False, or None for no verdict), base ("vs 212 in May"). The first is the lead and prints larger. draw(ax) adds the
        chart behind the lead number under them; without it, note says what the numbers mean together."""
        self._limit("scoreboard", "note", note)
        if not 2 <= len(items) <= 4:
            self._warn("scoreboard", "use 2 to 4 numbers")
        if not draw and not note:
            self._warn("scoreboard", "numbers alone leave half the slide empty: add draw= or note=")
        s = self.content("scoreboard", title, source, notes)
        n = max(1, len(items))
        lead = {2: 7, 3: 5, 4: 4}.get(n, 4)
        rest = (12 - lead) / max(1, n - 1)
        big, small = (60, 44) if draw else (88, 54)
        y = BODY_Y if draw else BODY_Y + 0.25
        h = 1.0 if draw else 1.5
        x = M
        for i, it in enumerate(items):
            wide = lead if i == 0 else rest
            w = wide * (COL + G) - G - 0.15
            self.text(s, x, y, w, 0.4, it["label"], size=18 * self.k, color=self.c("muted"))
            drop = 0 if i == 0 else (big - small) * 0.24 / 72   # both sit on one baseline
            self.figure(s, x, y + 0.42, w, h - drop, it["value"], big if i == 0 else small, color=self.c("mark" if i == 0 else "ink"))
            self._change(s, x, y + 0.5 + h, w, it, 18 * self.k)
            x += wide * (COL + G)
        if draw:
            top = y + h + 1.15
            self.picture(s, chart_png(f"chart-{len(self.prs.slides._sldIdLst)}", span(12), BODY_B - top, draw), M, top, span(12), BODY_B - top)
        elif note:
            self.line(s, M, y + h + 1.45, M + span(12), y + h + 1.45, color=self.c("ink"), width=1)
            self.text(s, M, y + h + 1.7, span(10), 1.4, note, size=28 * self.k, spacing=1.2)
        return s

    @_slide
    def number(self, title, value, context, side=None, source=None, notes=None):
        """One figure that is the point, a line of context, and 1 or 2 side figures [(value, label)] that support it."""
        self._limit("number", "context", context)
        if not side:
            self._warn("number", "one figure alone leaves the right half empty: add side=[(value, label)]")
        s = self.content("number", title, source, notes)
        self.figure(s, M, BODY_Y + 0.3, span(7), 2.4, value, 150, color=self.c("mark"))
        self.text(s, M, BODY_Y + 2.95, span(6), 1.5, context, size=28 * self.k, spacing=1.15)
        for i, (v, lab) in enumerate((side or [])[:2]):
            y = BODY_Y + 0.35 + i * 2.25
            self.line(s, col(8), y, col(8) + span(4), y, color=self.c("ink"), width=1)
            self.figure(s, col(8), y + 0.15, span(4), 0.85, v, 48)
            self.text(s, col(8), y + 1.1, span(4), 0.95, lab, size=20 * self.k, color=self.c("muted"), spacing=1.15)
        return s

    @_slide
    def chart(self, title, draw, takeaway, detail=None, source=None, notes=None, name=None):
        """A chart on 8 columns; on the other 4, what it means and why. draw(ax) draws it."""
        self._limit("chart", "takeaway", takeaway)
        self._limit("chart", "detail", detail)
        if not source:
            self._warn("chart", "a chart needs its source line")
        s = self.content("chart", title, source, notes)
        w, h = span(8) - 0.15, BODY_B - BODY_Y
        self.picture(s, chart_png(name or f"chart-{len(self.prs.slides._sldIdLst)}", w, h, draw), M, BODY_Y, w, h)
        x, tw = col(8) + 0.25, span(4) - 0.25
        th = 0.42 * line_count(takeaway, 26, tw, self.display, True) + 0.1
        self.text(s, x, BODY_Y + 0.2, tw, th, takeaway, size=26, bold=True, font=self.display, spacing=1.05)
        if detail:
            self.text(s, x, BODY_Y + th + 0.45, tw, BODY_B - BODY_Y - th - 0.45, detail, size=20 * self.k, color=self.c("ink"), spacing=1.25)
        return s

    @_slide
    def compare(self, title, left, right, source=None, notes=None):
        """Two sides: before and after, cost and return. Each a dict with head, body (a sentence or a list of short lines)
        and an optional figure. Give both sides the same parts."""
        s = self.content("compare", title, source, notes)
        mid = col(6) - G / 2
        self.line(s, mid, BODY_Y + 0.1, mid, BODY_B, width=1)
        if bool(left.get("figure")) != bool(right.get("figure")):
            self._warn("compare", "only one side has a figure: give both or neither")
        for i, side in enumerate((left, right)):
            body = side.get("body", "")
            self._limit("compare", "side", [side["head"], *([body] if isinstance(body, str) else body)])
            x, w = (M, span(6) - 0.4) if i == 0 else (col(6) + 0.25, span(6) - 0.25)
            y = BODY_Y + 0.05
            if side.get("figure"):
                self.figure(s, x, y, w, 1.35, side["figure"], 80)
                y += 1.6
            hh = 0.46 * line_count(side["head"], 26, w, self.display, True)
            self.text(s, x, y, w, hh + 0.05, side["head"], size=26, bold=True, font=self.display, spacing=1.05)
            y += hh + 0.25
            listed = not isinstance(body, str)
            self.text(s, x, y, w, BODY_B - y, list(body) if listed else body, size=20 * self.k, spacing=1.25, bullets=listed, after=0.5)
        return s

    @_slide
    def three(self, title, items, source=None, notes=None):
        """Three parallel points in open columns (never boxes): dicts with head, body and an optional figure."""
        if len(items) != 3:
            raise ValueError("three() takes exactly three items")
        s = self.content("three", title, source, notes)
        for i, it in enumerate(items):
            self._limit("three", "head", it["head"])
            self._limit("three", "body", it.get("body", ""))
            x, w, y = col(i * 4), span(4) - 0.3, BODY_Y + 0.15
            self.line(s, x, y, x + w, y, color=self.c("ink"), width=1)
            y += 0.25
            if it.get("figure"):
                self.figure(s, x, y, w, 1.15, it["figure"], 64)
                y += 1.4
            hh = 0.44 * max(line_count(t["head"], 24, w, self.display, True) for t in items)
            self.text(s, x, y, w, hh + 0.05, it["head"], size=24, bold=True, font=self.display, spacing=1.05)
            self.text(s, x, y + hh + 0.2, w, BODY_B - y - hh - 0.2, it.get("body", ""), size=20 * self.k, spacing=1.3)
        return s

    @_slide
    def gallery(self, title, items, source=None, notes=None):
        """2 to 5 things shown side by side: dicts with picture (a PNG from art() or a photo), name, line (price, size) and
        ground (the #RRGGBB of its tile). The pictures carry the slide, so draw them at one scale and from one angle."""
        n = len(items)
        if not 2 <= n <= 5:
            raise ValueError("gallery takes 2 to 5 items")
        s = self.content("gallery", title, source, notes)
        gap = 0.2
        w = (span(12) - gap * (n - 1)) / n
        h = 3.45
        for i, it in enumerate(items):
            x = M + i * (w + gap)
            if it.get("ground"):
                self.rect(s, x, BODY_Y, w, h, it["ground"])
            self.fill_picture(s, it["picture"], x, BODY_Y, w, h)
            self.text(s, x, BODY_Y + h + 0.2, w, 0.75, it["name"], size=20, bold=True, font=self.display, spacing=1.0)
            self.text(s, x, BODY_Y + h + 0.95, w, 0.4, it.get("line", ""), size=18 * self.k, color=self.c("muted"))
        return s

    @_slide
    def panels(self, title, items, source=None, notes=None):
        """2 or 3 full-height fields in colours the subject owns: dicts with ground, head, figure, lines (a list) and an
        optional picture. For choices or bundles, once in a deck."""
        n = len(items)
        if n not in (2, 3):
            raise ValueError("panels takes 2 or 3 items")
        s = self.content("panels", title, None, notes)
        for sh in list(s.shapes)[1:]:  # the fields run to the slide's foot, so the footer goes
            sh._element.getparent().remove(sh._element)
        top, w = 1.75, SW / n
        for i, it in enumerate(items):
            g = "#" + it["ground"].lstrip("#")
            fg = self.p.on(g)[0]
            if contrast(g, fg) < 4.5:
                self._warn("panels", f'text on {g} is under 4.5:1: pick a lighter or darker ground')
            self.rect(s, i * w, top, w, SH - top, g)
            x, tw, y = i * w + (M if i == 0 else 0.45), w - (M if i == 0 else 0.45) - 0.35, top + 0.35
            if it.get("picture"):
                self.fill_picture(s, it["picture"], x, y, min(tw, 3.0), 1.7)
                y += 1.95
            self.text(s, x, y, tw, 0.45, it["head"], size=22, bold=True, font=self.display, color=fg)
            self.figure(s, x, y + 0.5, tw, 1.0, it["figure"], 56, color=fg)
            self.text(s, x, y + 1.7, tw, SH - y - 2.0, it.get("lines", []), size=18 * self.k, color=fg, spacing=1.25)
        if source:
            self.text(s, i * w + 0.45, SH - 0.45, w - 0.8, 0.26, source, size=10, color=fg, anchor="b")
        return s

    @_slide
    def steps(self, title, steps, source=None, notes=None):
        """3 to 6 steps that happen in order: dicts with when, head and body."""
        if not 3 <= len(steps) <= 6:
            self._warn("steps", "use 3 to 6 steps")
        s = self.content("steps", title, source, notes)
        n, gap = max(1, len(steps)), 0.35
        w = (span(12) - gap * (n - 1)) / n
        ly = BODY_Y + 1.0
        self.line(s, M + 0.11, ly, M + (n - 1) * (w + gap) + 0.11, ly, color=self.c("prev"), width=1.5)
        hs = 24 if n <= 4 else 20
        hh = hs / 72 * 1.3 * max(line_count(st["head"], hs, w, self.display, True) for st in steps)
        for i, st in enumerate(steps):
            self._limit("steps", "head", st["head"])
            self._limit("steps", "body", st.get("body", ""))
            x = M + i * (w + gap)
            if st.get("when"):
                self.text(s, x, BODY_Y + 0.25, w, 0.4, st["when"], size=18 * self.k, color=self.c("muted"))
            self.rect(s, x, ly - 0.11, 0.22, 0.22, self.c("mark"), MSO_SHAPE.OVAL)
            self.text(s, x, ly + 0.45, w, hh + 0.05, st["head"], size=hs, bold=True, font=self.display, spacing=1.05)
            y = ly + 0.45 + hh + 0.2
            self.text(s, x, y, w, BODY_B - y, st.get("body", ""), size=(20 if n <= 4 else 17) * self.k, spacing=1.3)
        return s

    @_slide
    def table(self, title, header, rows, align=None, widths=None, highlight=None, total=None, takeaway=None, source=None, notes=None):
        """A real, editable table with no fills. Up to 7 rows and 6 columns; rows grow to use the slide. highlight: a row
        index set in bold. total: a last row with a rule above. takeaway: a sentence beside it."""
        self._limit("table", "note", takeaway)
        body = list(rows) + ([total] if total else [])
        ncol = len(header)
        if len(body) > 8 or ncol > 6:
            self._warn("table", "more than 7 rows or 6 columns: move the rest to a spreadsheet")
        s = self.content("table", title, source, notes)
        num = re.compile(r"^[+\-−]?[€$£]?[\d.,]+\s*(%|k|M|[a-z]+)?$")
        align = align or ["r" if any(num.match(str(r[c]).strip()) for r in body) and all(not str(r[c]).strip(" —-") or num.match(str(r[c]).strip()) for r in body) else "l" for c in range(ncol)]
        tw = span(8) if takeaway else span(12)
        rh = min(0.78, (BODY_B - BODY_Y - 0.1) / (len(body) + 1))
        size = 18 if rh >= 0.55 else 16
        gf = s.shapes.add_table(len(body) + 1, ncol, Inches(M), Inches(BODY_Y + 0.05), Inches(tw), Inches(rh * (len(body) + 1)))
        tbl, tblPr = gf.table, gf.table._tbl.tblPr
        tblPr.set("firstRow", "0")
        tblPr.set("bandRow", "0")
        sid = tblPr.find(qn("a:tableStyleId"))
        if sid is None:
            sid = etree.SubElement(tblPr, qn("a:tableStyleId"))
        sid.text = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"  # No Style, No Grid
        if widths is None:
            need = [max(text_width(str(r[c]), size, SANS, True) for r in [header] + body) + 0.35 for c in range(ncol)]
            if sum(need) > tw:
                self._warn("table", "the columns don't fit on one line: shorten the cells or drop a column")
            widths = need
        for c, fr in enumerate(widths):
            tbl.columns[c].width = Emu(int(Inches(tw) * fr / sum(widths)))
        for r in range(len(body) + 1):
            tbl.rows[r].height = Inches(rh)
            for c in range(ncol):
                cell = tbl.cell(r, c)
                is_head, is_total = r == 0, total is not None and r == len(body)
                cell.margin_left, cell.margin_right = Inches(0 if c == 0 else 0.1), Inches(0 if c == ncol - 1 else 0.1)
                cell.margin_top = cell.margin_bottom = Inches(0.03)
                cell.vertical_anchor = MSO_ANCHOR.BOTTOM if is_head else MSO_ANCHOR.MIDDLE
                tf = cell.text_frame
                tf.word_wrap = True
                p = tf.paragraphs[0]
                p.alignment = PP_ALIGN.RIGHT if align[c] == "r" else PP_ALIGN.LEFT
                run = p.add_run()
                run.text = glue(str(header[c] if is_head else body[r - 1][c]))
                f = run.font
                f.name, f.size = SANS, Pt(14 if is_head else size)
                f.bold = is_head or is_total or r - 1 == highlight
                f.color.rgb = _rgb(self.c("muted") if is_head else self.c("ink"))
                last = r == len(body)
                _cell_lines(cell, top=self.c("ink") if is_total else None, bottom=self.c("ink") if is_head else None if last else self.c("line"),
                            bottom_w=1.0 if is_head else 0.75)
        if takeaway:
            self.text(s, col(8) + 0.35, BODY_Y + 0.3, span(4) - 0.35, BODY_B - BODY_Y - 0.4, takeaway, size=24 * self.k, spacing=1.25)
        return s

    @_slide
    def closer(self, ask, steps=None, contact=None, notes=None):
        """The last slide: what you want them to do (2 to 10 words) and up to 3 next steps, each with who and when."""
        self._limit("closer", "ask", ask)
        if re.fullmatch(r"\s*(thank(s| you)|questions)\W*", ask, re.I):
            self._warn("closer", "say what you want them to do")
        field, fg, soft = self._field()
        s = self._new("closer", field=field, notes=notes)
        self._head(self.text(s, M, 0.9, balanced_width(ask, 54, span(10), self.display), 2.5, ask, size=54, bold=True, font=self.display, color=self._cover_ink(fg), anchor="b", spacing=0.98))
        for i, st in enumerate((steps or [])[:3]):
            x, w = col(i * 4), span(4) - 0.3
            self.line(s, x, 3.95, x + w, 3.95, color=soft, width=1)
            self.text(s, x, 4.2, w, 2.0, st, size=22, color=fg, spacing=1.25)
        self.text(s, M, 6.45, span(10), 0.4, [[(self.brand, {"bold": True, "color": fg})] + ([("    " + contact, {})] if contact else [])], size=14, color=soft, anchor="b")
        return s

    # ---- save
    def save(self, path):
        """Write the file with its properties set, and the notes entry python-pptx leaves out (Keynote refuses a deck
        with speaker notes without it)."""
        props = self.prs.core_properties
        props.title, props.author, props.last_modified_by, props.comments = self.title, self.brand, self.brand, ""
        props.created = props.modified = datetime.now(timezone.utc).replace(tzinfo=None)
        _add_notes_master_id(self.prs)
        self.prs.save(path)
        print(f"saved {path}: {len(self.prs.slides._sldIdLst)} slides, {len(self.warnings)} warnings")
        return path


def _no_theme_style(shape):
    """Drop the theme style python-pptx attaches (its effect reference draws a shadow in Keynote and PowerPoint)."""
    st = shape._element.find(qn("p:style"))
    if st is not None:
        shape._element.remove(st)


def _cell_lines(cell, top=None, bottom=None, bottom_w=0.75):
    """Borders in schema order (lnL, lnR, lnT, lnB, then the fill), so strict readers accept the table."""
    tcPr = cell._tc.get_or_add_tcPr()
    for child in list(tcPr):
        tcPr.remove(child)
    for tag, colour, w in (("a:lnL", None, 0), ("a:lnR", None, 0), ("a:lnT", top, 1.0), ("a:lnB", bottom, bottom_w)):
        ln = etree.SubElement(tcPr, qn(tag), {"w": str(int(Pt(w))) if colour else "0"})
        if colour:
            fill = etree.SubElement(ln, qn("a:solidFill"))
            etree.SubElement(fill, qn("a:srgbClr"), {"val": colour})
        else:
            etree.SubElement(ln, qn("a:noFill"))
    etree.SubElement(tcPr, qn("a:noFill"))


def _add_notes_master_id(prs):
    """python-pptx relates the notes master but never lists it in presentation.xml; Keynote then rejects the file."""
    el = prs.part._element
    if el.find(qn("p:notesMasterIdLst")) is not None:
        return
    rid = [r for r, rel in prs.part.rels.items() if rel.reltype.endswith("/notesMaster")]
    if not rid:
        return
    lst = etree.Element(qn("p:notesMasterIdLst"))
    etree.SubElement(lst, qn("p:notesMasterId"), {qn("r:id"): rid[0]})
    el.find(qn("p:sldMasterIdLst")).addnext(lst)


def keynote_safe(path: str) -> str:
    """For a deck you built without Deck: add the notes entry in place, so Keynote opens it."""
    prs = Presentation(path)
    _add_notes_master_id(prs)
    prs.save(path)
    return path
