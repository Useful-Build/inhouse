"""Inhouse slide helpers: one grid, one register, eleven slide archetypes with copy limits.

Import it, build every slide through a `Deck` method, save, then run check_deck.py:

    import sys; sys.path.insert(0, "/opt/inhouse/plugin/skills/slides/scripts")
    from deck import Deck, hbar, vbar, change_bars, lines, money, compact, pct

Only standard python-pptx parts are written (text boxes, rectangles, ovals, triangles, straight lines, pictures,
tables, notes), so the file opens in PowerPoint, Keynote, Google Slides and LibreOffice. `Deck.save` also adds the
notes-master entry python-pptx leaves out, without which Keynote refuses any deck that has speaker notes.

Written by Inhouse. The grid, archetype names and copy limits adapt bassimeledath/beautiful-slides (MIT); the type
and colour rules adapt Anthropic's pptx skill (Apache 2.0). See NOTICE beside this folder.
"""
from __future__ import annotations

import os
import re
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

# ---------------------------------------------------------------- palette (fixed for every Inhouse file)
INK, MUTED, HAIR, PALE = "101828", "475467", "E4E7EC", "B8C0CC"
UP, DOWN, WHITE, SOFT = "237A37", "B42318", "FFFFFF", "D0D5DD"  # SOFT: secondary text on a dark field
DEFAULT_ACCENT = "0F766E"
TITLE_FONT, BODY_FONT = "Cambria", "Calibri"  # Caladea and Carlito stand in for them at the same widths
CHART_FONTS = ["Carlito", "Calibri", "DejaVu Sans"]

# ---------------------------------------------------------------- grid (inches, 16:9)
SW, SH = 13.333, 7.5
M, G = 0.667, 0.167                       # side margin, gutter
COL = (SW - 2 * M - 11 * G) / 12          # one of 12 columns
TITLE_Y, TITLE_H = 0.5, 1.05              # every content title sits here
BODY_Y, BODY_B = 1.85, 6.55               # content area top and bottom
FOOT_Y, FOOT_H = 6.92, 0.26


def col(i: int) -> float:
    """Left edge of column i (0 to 11), inches."""
    return M + i * (COL + G)


def span(n: int) -> float:
    """Width of n columns with their gutters, inches."""
    return n * COL + (n - 1) * G


# ---------------------------------------------------------------- measuring (same fonts the checker uses)
_STAND_IN = {"Calibri": "Carlito", "Cambria": "Caladea"}


def text_width(s: str, size: float, font: str = BODY_FONT, bold: bool = False) -> float:
    """Width of one line of text in inches, measured with the runner's same-width stand-in font."""
    from matplotlib import font_manager
    from PIL import ImageFont
    fam = _STAND_IN.get(font, font)
    try:
        path = font_manager.findfont(font_manager.FontProperties(family=fam, weight="bold" if bold else "normal"),
                                     fallback_to_default=False)
    except ValueError:
        path = font_manager.findfont(font_manager.FontProperties(family="DejaVu Sans"))
    return ImageFont.truetype(path, 200).getlength(s) / 200 * size / 72


def line_count(s: str, size: float, w: float, font: str = BODY_FONT, bold: bool = False) -> int:
    """About how many lines s takes in a box w inches wide (word wrap, measured)."""
    n, cur = 1, 0.0
    space = text_width(" ", size, font, bold)
    for word in s.split():
        ww = text_width(word, size, font, bold)
        if cur and cur + space + ww > w:
            n, cur = n + 1, ww
        else:
            cur += (space if cur else 0) + ww
    return n


def balanced_width(s: str, size: float, max_w: float, font: str = TITLE_FONT, bold: bool = True) -> float:
    """A box width that splits a wrapping headline into even lines instead of leaving one word alone."""
    full = text_width(s, size, font, bold)
    if full <= max_w:
        return max_w
    lines = -(-full // max_w)
    return min(max_w, full / lines * 1.06 + size / 72)


# ---------------------------------------------------------------- number formats
def money(v: float, sym: str = "€", dec: int = 0) -> str:
    sign = "−" if v < 0 else ""
    return f"{sign}{sym}{abs(v):,.{dec}f}"


def compact(v: float, sym: str = "€") -> str:
    """€23.6k, €1.2M: truncated, never rounded up (€999,999 is €999.9k, not €1.0M)."""
    a, sign = abs(v), "−" if v < 0 else ""
    for div, suf in ((1e6, "M"), (1e3, "k")):
        if a >= div:
            t = int(a / div * 10) / 10
            return f"{sign}{sym}{t:,.1f}{suf}".replace(".0" + suf, suf)
    return f"{sign}{sym}{a:,.0f}"


def pct(v: float, dec: int = 0, sign: bool = False) -> str:
    """v is a fraction (0.13 is 13%). sign=True writes +13% or −13%."""
    s = f"{abs(v) * 100:.{dec}f}%"
    if sign:
        return ("+" if v > 0 else "−" if v < 0 else "") + s
    return ("−" if v < 0 else "") + s


# ---------------------------------------------------------------- colour helpers
def _rgb(h: str) -> RGBColor:
    return RGBColor.from_string(h.lstrip("#").upper())


def _lum(h: str) -> float:
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def contrast(a: str, b: str) -> float:
    la, lb = sorted((_lum(a), _lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def readable(h: str, on: str = WHITE, ratio: float = 4.5) -> str:
    """Darken h until it reads as text on `on` (WCAG ratio)."""
    h = h.lstrip("#").upper()
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    while contrast(f"{r:02X}{g:02X}{b:02X}", on) < ratio and (r or g or b):
        r, g, b = (int(x * 0.92) for x in (r, g, b))
    return f"{r:02X}{g:02X}{b:02X}"


# ---------------------------------------------------------------- charts (matplotlib, drawn at box size)
_STYLE = {"accent": DEFAULT_ACCENT}


def _rc() -> dict:
    return {
        "font.family": "sans-serif", "font.sans-serif": CHART_FONTS, "font.size": 13,
        "text.color": "#" + INK, "axes.labelcolor": "#" + MUTED, "axes.edgecolor": "#" + HAIR,
        "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
        "axes.grid": False, "grid.color": "#" + HAIR, "grid.linewidth": 0.8, "axes.axisbelow": True,
        "xtick.color": "#" + MUTED, "ytick.color": "#" + INK, "xtick.labelsize": 12, "ytick.labelsize": 13,
        "ytick.left": False, "xtick.bottom": False, "legend.frameon": False, "axes.facecolor": "white",
        "figure.facecolor": "white", "svg.fonttype": "none",
    }


def chart_png(name: str, w: float, h: float, draw) -> str:
    """Draw a chart at exactly w x h inches (the box it will fill) so its text is true slide point sizes.

    `draw(ax)` gets the axes; use hbar, vbar, change_bars or lines below, or plain matplotlib. Returns the PNG path
    in $TMPDIR. Look at it with the Read tool before you trust it.
    """
    with plt.rc_context(_rc()):
        fig = plt.figure(figsize=(w, h), dpi=200, layout="constrained")
        fig.get_layout_engine().set(w_pad=0.04, h_pad=0.04)
        draw(fig.add_subplot())
        path = os.path.join(os.environ.get("TMPDIR") or tempfile.gettempdir(), f"{re.sub(r'[^a-z0-9-]+', '-', name.lower())}.png")
        fig.savefig(path, dpi=200)
        plt.close(fig)
    return path


def _colours(labels, highlight):
    hi = set([highlight] if isinstance(highlight, str) else (highlight or []))
    acc = "#" + _STYLE["accent"]
    return [acc if (not hi or lab in hi) else "#" + PALE for lab in labels]


def hbar(ax, labels, values, highlight=None, fmt=lambda v: f"{v:,.0f}", sort=True):
    """Ranked horizontal bars, largest on top, values at the bar ends. highlight: the label(s) in the accent."""
    pairs = sorted(zip(labels, values), key=lambda p: p[1], reverse=True) if sort else list(zip(labels, values))
    labs, vals = [p[0] for p in pairs][::-1], [p[1] for p in pairs][::-1]
    ax.barh(labs, vals, color=_colours(labs, highlight), height=0.62)
    top = max(vals) if vals else 1
    for i, v in enumerate(vals):
        ax.text(v + top * 0.015, i, fmt(v), va="center", ha="left", fontsize=13, color="#" + INK)
    ax.set_xlim(0, top * 1.18)
    ax.xaxis.set_visible(False)
    ax.spines["bottom"].set_visible(False)
    ax.tick_params(axis="y", pad=6)


def vbar(ax, labels, values, highlight=None, fmt=lambda v: f"{v:,.0f}"):
    """Columns in data order (use for periods), values above, no y axis."""
    ax.bar(labels, values, color=_colours(labels, highlight), width=0.62)
    top = max(values) if values else 1
    for i, v in enumerate(values):
        ax.text(i, v + top * 0.02, fmt(v), ha="center", va="bottom", fontsize=13, color="#" + INK)
    ax.set_ylim(0, top * 1.15)
    ax.yaxis.set_visible(False)
    ax.tick_params(axis="x", colors="#" + INK, labelsize=13)


def change_bars(ax, labels, deltas, fmt=lambda v: f"{v:+,.0f}"):
    """Diverging bars sorted from biggest gain to biggest loss: gains in the accent, losses in the down colour."""
    pairs = sorted(zip(labels, deltas), key=lambda p: p[1])
    labs, vals = [p[0] for p in pairs], [p[1] for p in pairs]
    ax.barh(labs, vals, color=["#" + (_STYLE["accent"] if v >= 0 else DOWN) for v in vals], height=0.62)
    span_ = (max(vals + [0]) - min(vals + [0])) or 1
    for i, v in enumerate(vals):
        ax.text(v + (span_ * 0.012 if v >= 0 else -span_ * 0.012), i, fmt(v).replace("-", "−"),
                va="center", ha="left" if v >= 0 else "right", fontsize=13, color="#" + INK)
    ax.axvline(0, color="#" + INK, linewidth=0.9)
    ax.set_xlim(min(vals + [0]) - span_ * 0.2, max(vals + [0]) + span_ * 0.2)
    ax.xaxis.set_visible(False)
    ax.spines["bottom"].set_visible(False)


def lines(ax, x, series: dict, highlight=None, fmt=lambda v: f"{v:,.0f}", dashed=(), zero=True, label_last=True):
    """Lines labelled at their right ends (no legend). highlight: the series in the accent; dashed: e.g. last period."""
    names = list(series)
    hi = highlight if highlight is not None else names[0]
    ends = []
    for n in names:
        y = series[n]
        on = n == hi
        ax.plot(x, y, color="#" + (_STYLE["accent"] if on else PALE), linewidth=2.8 if on else 1.9,
                linestyle="--" if n in dashed else "-", zorder=3 if on else 2, solid_capstyle="round")
        if on:
            ax.plot([x[-1]], [y[-1]], "o", color="#" + _STYLE["accent"], markersize=6, zorder=4)
        ends.append([y[-1], n, on])
    ax.grid(axis="y")
    ax.yaxis.set_major_locator(matplotlib.ticker.MaxNLocator(4))
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: fmt(v)))
    ax.tick_params(axis="y", colors="#" + MUTED, labelsize=12)
    if zero:
        ax.set_ylim(bottom=0)
    lo, hi_ = ax.get_ylim()
    gap = (hi_ - lo) * 0.075
    ends.sort(key=lambda e: e[0])
    for i in range(1, len(ends)):  # keep end labels apart
        ends[i][0] = max(ends[i][0], ends[i - 1][0] + gap)
    for yv, n, on in ends:
        txt = f"{n}  {fmt(series[n][-1])}" if label_last else n
        ax.annotate(txt, xy=(1.0, yv), xycoords=("axes fraction", "data"), xytext=(8, 0), textcoords="offset points",
                    va="center", fontsize=13, color="#" + (INK if on else MUTED), fontweight="bold" if on else "normal",
                    annotation_clip=False)


# ---------------------------------------------------------------- the deck
LIMITS = {  # words, per archetype field: past these the slide stops reading at a glance
    ("marquee", "title"): 8, ("marquee", "subtitle"): 16, ("divider", "text"): 4, ("verdict", "claim"): 16,
    ("verdict", "proof"): 20, ("number", "context"): 12, ("proof_plot", "takeaway"): 10, ("proof_plot", "detail"): 40,
    ("counterweight", "side"): 40, ("triptych", "head"): 3, ("triptych", "body"): 24, ("runway", "head"): 4,
    ("runway", "body"): 18, ("resolution", "ask"): 10, ("scoreboard", "note"): 24, ("table", "takeaway"): 30,
    ("title", "title"): 22,
}
_UNIT = r"(?:%|€|\$|£|k\b|M\b|EUR|pts?\b|pp\b|units?\b|weeks?\b|days?\b|orders?\b|items?\b|x\b)"


def glue(s: str) -> str:
    """Keep a number with its unit on one line (non-breaking spaces)."""
    s = re.sub(rf"(\d)[ ]+({_UNIT})", "\\1\u00a0\\2", s)
    s = re.sub(r"([€$£])[ ]+(\d)", "\\1\u00a0\\2", s)
    return re.sub(r"(\d)[ ]+(to|–|-)[ ]+(\d)", "\\1\u00a0\\2\u00a0\\3", s)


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
    """One deck, one register. register: "boardroom" (default), "brand" (pitches, launches), "editorial"."""

    def __init__(self, title: str, brand: str, register: str = "boardroom", accent: str | None = None):
        if register not in ("boardroom", "brand", "editorial"):
            raise ValueError("register is boardroom, brand or editorial")
        self.register, self.brand, self.title = register, brand, title
        self.accent = readable(accent or DEFAULT_ACCENT, WHITE, 4.5)  # also reads as white text's field
        _STYLE["accent"] = self.accent
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(SW), Inches(SH)
        self.warnings: list[str] = []
        self._last_kinds: list[str] = []
        self._pending, self._building = 1, 0
        self.title_size = 32 if register == "editorial" else 30

    # ---- low-level drawing (use these for a custom slide too)
    def text(self, slide, x, y, w, h, content, size=18, bold=False, color=INK, font=BODY_FONT, align="l",
             anchor="t", spacing=1.2, after=0.35, bullets=False):
        """A fixed text box (no autofit). content: a string ("\\n" between paragraphs) or a list of paragraphs;
        a paragraph may be a list of runs (text, {"bold":, "color":, "size":, "font":})."""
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
                        etree.SubElement(el, qn("a:srgbClr"), {"val": self.accent})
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

    def line(self, slide, x1, y1, x2, y2, color=HAIR, width=0.75):
        c = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
        c.line.color.rgb = _rgb(color)
        c.line.width = Pt(width)
        _no_theme_style(c)
        return c

    def picture(self, slide, path, x, y, w, h):
        return slide.shapes.add_picture(path, Inches(x), Inches(y), Inches(w), Inches(h))

    def chart(self, name, w, h, draw):
        return chart_png(name, w, h, draw)

    # ---- slide frames
    def _new(self, kind, field=None, notes=None):
        if len(self._last_kinds) >= 2 and self._last_kinds[-1] == self._last_kinds[-2] == kind:
            self._warn(kind, "", f"third {kind} in a row: change the layout of one of them")
        self._last_kinds.append(kind)
        s = self.prs.slides.add_slide(self.prs.slide_layouts[6])
        if field:
            s.background.fill.solid()
            s.background.fill.fore_color.rgb = _rgb(field)
        if notes:
            s.notes_slide.notes_text_frame.text = notes
        return s

    def _warn(self, kind, fld, msg):
        where = f"{kind} {fld}".strip()
        self.warnings.append(f"WARN slide {self._pending} {where}: {msg}")

    def _limit(self, kind, fld, txt):
        lim = LIMITS.get((kind, fld))
        n = len(re.findall(r"\S+", " ".join(txt) if isinstance(txt, (list, tuple)) else (txt or "")))
        if lim and n > lim:
            self._warn(kind, fld, f"{n} words, limit {lim}: cut it")

    @_slide
    def content(self, kind, title, source=None, notes=None):
        """A white content slide with the fixed title, footer, source and slide number. Returns the slide."""
        self._limit("title", "title", title)
        if title.rstrip().endswith("."):
            self._warn(kind, "title", "drop the full stop at the end of the title")
        s = self._new(kind, notes=notes)
        self.text(s, M, TITLE_Y, balanced_width(title, self.title_size, span(11)), TITLE_H, title, size=self.title_size,
                  bold=True, font=TITLE_FONT, spacing=1.0)
        n = len(self.prs.slides._sldIdLst)
        if source:
            self.text(s, M, FOOT_Y, span(9), FOOT_H, source, size=10, color=MUTED, anchor="b")
        self.text(s, col(9), FOOT_Y, span(3), FOOT_H, [[(self.brand, {}), ("    " + str(n), {"color": INK, "bold": True})]],
                  size=10, color=MUTED, align="r", anchor="b")
        return s

    @staticmethod
    def _soft(field):
        """Secondary text on a coloured field: the soft grey when it reads (4.5:1), else white."""
        return SOFT if contrast(SOFT, field) >= 4.5 else WHITE

    def _field(self):
        return {"boardroom": INK, "brand": self.accent, "editorial": None}[self.register]

    # ---- archetypes
    @_slide
    def marquee(self, title, subtitle=None, kicker=None, meta=None, notes=None):
        """Opener. title 2-8 words; subtitle up to 16 words; kicker a short label above; meta e.g. the date."""
        self._limit("marquee", "title", title)
        self._limit("marquee", "subtitle", subtitle)
        field = self._field()
        s = self._new("marquee", field=field, notes=notes)
        fg, soft = (WHITE, self._soft(field)) if field else (INK, MUTED)
        if kicker:
            self.text(s, M, 1.35, span(10), 0.45, kicker, size=18, bold=True, color=soft if field else self.accent)
        self.text(s, M, 1.85, balanced_width(title, 60, span(10)), 2.75, title, size=60, bold=True, font=TITLE_FONT, color=fg, anchor="b", spacing=0.98)
        if subtitle:
            self.text(s, M, 4.85, span(8), 1.0, subtitle, size=22, color=soft, spacing=1.15)
        foot = [[(self.brand, {"bold": True, "color": fg})] + ([("    " + meta, {})] if meta else [])]
        self.text(s, M, 6.45, span(10), 0.4, foot, size=14, color=soft, anchor="b")
        return s

    @_slide
    def divider(self, text, number=None, notes=None):
        """Section break. text 1-4 words; number e.g. "02"."""
        self._limit("divider", "text", text)
        field = self.accent if self.register == "brand" else None
        s = self._new("divider", field=field, notes=notes)
        fg = WHITE if field else INK
        if number:
            self.text(s, M, 2.35, span(3), 0.6, number, size=24, bold=True, font=TITLE_FONT, color=self._soft(field) if field else self.accent)
        self.text(s, M, 3.0, balanced_width(text, 56, span(10)), 1.7, text, size=56, bold=True, font=TITLE_FONT, color=fg, spacing=0.98)
        return s

    @_slide
    def verdict(self, claim, proof=None, source=None, notes=None):
        """One claim in big type (up to 16 words) and a proof line (up to 20 words). No title bar."""
        self._limit("verdict", "claim", claim)
        self._limit("verdict", "proof", proof)
        s = self._new("verdict", notes=notes)
        self.text(s, M, 1.2, balanced_width(claim, 46, span(10)), 3.4, claim, size=46, bold=True, font=TITLE_FONT, anchor="b", spacing=1.0)
        if proof:
            self.text(s, M, 4.95, span(8), 1.2, proof, size=22, color=MUTED, spacing=1.2)
        n = len(self.prs.slides._sldIdLst)
        if source:
            self.text(s, M, FOOT_Y, span(9), FOOT_H, source, size=10, color=MUTED, anchor="b")
        self.text(s, col(9), FOOT_Y, span(3), FOOT_H, [[(self.brand, {}), ("    " + str(n), {"color": INK, "bold": True})]],
                  size=10, color=MUTED, align="r", anchor="b")
        return s

    @_slide
    def number(self, title, value, context, compare=None, side=None, source=None, notes=None):
        """Number Hammer: one big figure (value), a context line up to 12 words, an optional compare line, and up
        to two side figures [(value, label)] that support it."""
        self._limit("number", "context", context)
        s = self.content("number", title, source, notes)
        self.text(s, M, BODY_Y + 0.15, span(7), 1.95, value, size=120, bold=True, font=TITLE_FONT, color=self.accent,
                  anchor="b", spacing=0.9)
        self.text(s, M, BODY_Y + 2.3, span(6), 0.95, context, size=24, spacing=1.15)
        if compare:
            self.text(s, M, BODY_Y + 3.35, span(6), 0.85, compare, size=16, color=MUTED, spacing=1.2)
        for i, (v, lab) in enumerate((side or [])[:2]):
            y = BODY_Y + 0.35 + i * 2.1
            self.line(s, col(8), y, col(8) + span(4), y, color=INK, width=1)
            self.text(s, col(8), y + 0.18, span(4), 0.8, v, size=40, bold=True, font=TITLE_FONT, spacing=1.0)
            self.text(s, col(8), y + 1.0, span(4), 0.85, lab, size=16, color=MUTED, spacing=1.15)
        return s

    @_slide
    def scoreboard(self, title, items, note=None, source=None, notes=None):
        """2-4 headline numbers in a row, no boxes. items: dicts with label, value, delta (e.g. "13%"),
        direction ("up", "down" or None), good (True, False or None for neutral), base (e.g. "vs Oct 380"),
        highlight (True for the one number that matters)."""
        self._limit("scoreboard", "note", note)
        if not 2 <= len(items) <= 4:
            self._warn("scoreboard", "items", "use 2 to 4 numbers")
        s = self.content("scoreboard", title, source, notes)
        n = max(1, len(items))
        cols = 12 // n
        for i, it in enumerate(items):
            x, w = col(i * cols), span(cols) - G
            y = BODY_Y + 0.35
            self.line(s, x, y, x + w, y, color=INK, width=1)
            self.text(s, x, y + 0.2, w, 0.4, it["label"], size=16, color=MUTED)
            self.text(s, x, y + 0.65, w, 1.05, it["value"], size=54, bold=True, font=TITLE_FONT,
                      color=self.accent if it.get("highlight") else INK, spacing=1.0)
            d = it.get("delta")
            if d:
                good = it.get("good")
                c = MUTED if good is None else (UP if good else DOWN)
                dy = y + 1.9
                tx = x
                if it.get("direction") in ("up", "down"):
                    tri = self.rect(s, x, dy + 0.085, 0.17, 0.15, c, MSO_SHAPE.ISOSCELES_TRIANGLE)
                    if it["direction"] == "down":
                        tri.rotation = 180
                    tx = x + 0.26
                self.text(s, tx, dy, w - (tx - x), 0.4, [[(d, {"bold": True, "color": c}), ("  " + it.get("base", ""), {})]],
                          size=16, color=MUTED)
        if note:
            self.text(s, M, BODY_Y + 3.1, span(10), 1.2, note, size=20, spacing=1.25)
        return s

    @_slide
    def proof_plot(self, title, draw, takeaway, detail=None, source=None, notes=None, name=None):
        """Chart on 8 columns, takeaway (4-10 words, 24 pt) and detail (up to 40 words) on 4. draw(ax) draws it."""
        self._limit("proof_plot", "takeaway", takeaway)
        self._limit("proof_plot", "detail", detail)
        if not source:
            self._warn("proof_plot", "source", "a chart slide needs its source line")
        s = self.content("proof_plot", title, source, notes)
        w, h = span(8) - 0.15, BODY_B - BODY_Y
        png = chart_png(name or f"chart-{len(self.prs.slides._sldIdLst)}", w, h, draw)
        self.picture(s, png, M, BODY_Y, w, h)
        self.text(s, col(8) + 0.25, BODY_Y + 0.45, span(4) - 0.25, 1.6, takeaway, size=24, bold=True, font=TITLE_FONT,
                  color=self.accent, spacing=1.08)
        if detail:
            self.text(s, col(8) + 0.25, BODY_Y + 2.15, span(4) - 0.25, 2.4, detail, size=16, color=INK, spacing=1.3)
        return s

    @_slide
    def counterweight(self, title, left, right, source=None, notes=None):
        """Two sides, 6 + 6 columns. left/right: dicts with head, body (a string or list of bullet lines), and an
        optional figure (a big number above the head). Up to 40 words a side. The right side is the one in accent."""
        s = self.content("counterweight", title, source, notes)
        mid = col(6) - G / 2
        self.line(s, mid, BODY_Y + 0.1, mid, BODY_B - 0.2, color=HAIR, width=1)
        for i, side in enumerate((left, right)):
            self._limit("counterweight", "side", [side.get("head", "")] + ([side["body"]] if isinstance(side.get("body"), str) else list(side.get("body", []))))
            x, w = (col(0), span(6) - 0.35) if i == 0 else (col(6) + 0.2, span(6) - 0.2)
            y = BODY_Y + 0.1
            if side.get("figure"):
                self.text(s, x, y, w, 1.1, side["figure"], size=60, bold=True, font=TITLE_FONT,
                          color=self.accent if i == 1 else INK, spacing=1.0)
                y += 1.3
            hh = 0.42 * line_count(side["head"], 24, w, TITLE_FONT, True)
            self.text(s, x, y, w, hh + 0.1, side["head"], size=24, bold=True, font=TITLE_FONT, spacing=1.05)
            body = side.get("body")
            if body:
                bl = isinstance(body, (list, tuple))
                by = y + hh + 0.3
                self.text(s, x, by, w, BODY_B - by, list(body) if bl else body, size=18, spacing=1.25,
                          bullets=bl, after=0.45)
        return s

    @_slide
    def triptych(self, title, items, source=None, notes=None):
        """Three parallel units, no filled tiles. items: 3 dicts with head (1-3 words), body (up to 24 words) and an
        optional figure (a number or short word in the accent)."""
        if len(items) != 3:
            self._warn("triptych", "items", "a triptych has exactly three items")
        s = self.content("triptych", title, source, notes)
        for i, it in enumerate(items[:3]):
            self._limit("triptych", "head", it["head"])
            self._limit("triptych", "body", it.get("body", ""))
            x, w = col(i * 4), span(4) - 0.25
            y = BODY_Y + 0.3
            self.line(s, x, y, x + w, y, color=INK, width=1.25)
            y += 0.3
            if it.get("figure"):
                self.text(s, x, y, w, 0.95, it["figure"], size=44, bold=True, font=TITLE_FONT, color=self.accent, spacing=1.0)
                y += 1.15
            self.text(s, x, y, w, 0.5, it["head"], size=22, bold=True, spacing=1.05)
            self.text(s, x, y + 0.6, w, BODY_B - y - 0.6, it.get("body", ""), size=17, spacing=1.3)
        return s

    @_slide
    def runway(self, title, steps, source=None, notes=None):
        """3-7 steps in one direction. steps: dicts with head (up to 4 words), body (up to 18 words), optional when."""
        if not 3 <= len(steps) <= 7:
            self._warn("runway", "steps", "use 3 to 7 steps")
        s = self.content("runway", title, source, notes)
        n = max(1, len(steps))
        gap = 0.3
        w = (span(12) - gap * (n - 1)) / n
        ly = BODY_Y + 0.95
        self.line(s, M + 0.11, ly, M + (n - 1) * (w + gap) + 0.11, ly, color=PALE, width=1.5)
        for i, st in enumerate(steps):
            self._limit("runway", "head", st["head"])
            self._limit("runway", "body", st.get("body", ""))
            x = M + i * (w + gap)
            if st.get("when"):
                self.text(s, x, BODY_Y + 0.2, w, 0.4, st["when"], size=15, bold=True, color=self.accent)
            self.rect(s, x, ly - 0.11, 0.22, 0.22, self.accent if i == 0 else INK, MSO_SHAPE.OVAL)
            hh = max(0.36 * line_count(st["head"], 20, w, BODY_FONT, True) for st in steps)  # same for every step
            self.text(s, x, ly + 0.4, w, hh + 0.08, st["head"], size=20, bold=True, spacing=1.05)
            by = ly + 0.4 + hh + 0.2
            self.text(s, x, by, w, BODY_B - by, st.get("body", ""), size=16, spacing=1.3, color=INK)
        return s

    @_slide
    def table(self, title, header, rows, align=None, widths=None, highlight=None, total=None, takeaway=None,
              source=None, notes=None):
        """A quiet table: no fills, muted header, numbers right-aligned, hairlines. Up to 7 rows and 6 columns.
        align: "l"/"r" per column (default: numbers right, text left). highlight: row index in the accent.
        total: a last row in bold with a rule above. takeaway: a sentence on the 4 right columns (table on 8)."""
        self._limit("table", "takeaway", takeaway)
        body = list(rows) + ([total] if total else [])
        if len(body) > 8 or len(header) > 6:
            self._warn("table", "size", "more than 7 rows or 6 columns: move the rest to a spreadsheet")
        s = self.content("table", title, source, notes)
        ncol = len(header)
        num = re.compile(r"^[+\-−]?[€$£]?[\d.,]+\s*(%|k|M|[a-z]+)?$")  # 12, €6.50, 13%, 24 units: right-aligned
        align = align or ["r" if c and all(num.match(str(r[c]).strip()) for r in body) else "l" for c in range(ncol)]
        tw = span(8) if takeaway else span(12)
        rh = 0.5
        gf = s.shapes.add_table(len(body) + 1, ncol, Inches(M), Inches(BODY_Y + 0.1), Inches(tw), Inches(rh * (len(body) + 1)))
        tbl = gf.table
        tblPr = tbl._tbl.tblPr
        tblPr.set("firstRow", "0")
        tblPr.set("bandRow", "0")
        sid = tblPr.find(qn("a:tableStyleId"))
        if sid is None:
            sid = etree.SubElement(tblPr, qn("a:tableStyleId"))
        sid.text = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"  # No Style, No Grid
        if widths is None:
            lens = [max(len(str(r[c])) for r in [header] + body) + 4 for c in range(ncol)]
            widths = [l_ / sum(lens) for l_ in lens]
        for c, fr in enumerate(widths):
            tbl.columns[c].width = Emu(int(Inches(tw) * fr / sum(widths)))
        for r in range(len(body) + 1):
            tbl.rows[r].height = Inches(rh)
            for c in range(ncol):
                cell = tbl.cell(r, c)
                is_head, is_total = r == 0, total is not None and r == len(body)
                hi = highlight is not None and r - 1 == highlight
                val = str(header[c] if is_head else body[r - 1][c])
                cell.margin_left = cell.margin_right = Inches(0.08)
                cell.margin_top = cell.margin_bottom = Inches(0.03)
                cell.vertical_anchor = MSO_ANCHOR.MIDDLE
                tf = cell.text_frame
                tf.word_wrap = True
                p = tf.paragraphs[0]
                p.alignment = PP_ALIGN.RIGHT if align[c] == "r" else PP_ALIGN.LEFT
                run = p.add_run()
                run.text = glue(val)
                f = run.font
                f.name, f.size = BODY_FONT, Pt(13 if is_head else 16)
                f.bold = is_head or is_total or hi
                f.color.rgb = _rgb(MUTED if is_head else (self.accent if hi else INK))
                below = INK if is_head else (HAIR if r < len(body) else INK)
                above = INK if is_total else None
                _cell_lines(cell, top=above, bottom=below, bottom_w=1.0 if (is_head or r == len(body)) else 0.75)
        if takeaway:
            self.text(s, col(8) + 0.25, BODY_Y + 0.1, span(4) - 0.25, 3.0, takeaway, size=20, spacing=1.3)
        return s

    @_slide
    def resolution(self, ask, steps=None, contact=None, notes=None):
        """Closer: the ask as an imperative (2-10 words, never just "Thank you"), up to 3 next steps, a contact line."""
        self._limit("resolution", "ask", ask)
        if re.fullmatch(r"\s*thank(s| you)\W*", ask, re.I):
            self._warn("resolution", "ask", "say what you want them to do, not just thank you")
        field = self._field()
        s = self._new("resolution", field=field, notes=notes)
        fg, soft = (WHITE, self._soft(field)) if field else (INK, MUTED)
        self.text(s, M, 0.9, balanced_width(ask, 50, span(10)), 2.5, ask, size=50, bold=True, font=TITLE_FONT, color=fg, anchor="b", spacing=1.0)
        for i, st in enumerate((steps or [])[:3]):
            x, w = col(i * 4), span(4) - 0.3
            self.line(s, x, 3.95, x + w, 3.95, color=soft if field else INK, width=1)
            self.text(s, x, 4.15, w, 0.45, f"{i + 1:02d}", size=16, bold=True, color=soft if field else self.accent)
            self.text(s, x, 4.6, w, 1.5, st, size=18, color=fg, spacing=1.25)
        if contact:
            self.text(s, M, 6.45, span(10), 0.4, [[(self.brand, {"bold": True, "color": fg}), ("    " + contact, {})]],
                      size=14, color=soft, anchor="b")
        return s

    # ---- save
    def save(self, path):
        props = self.prs.core_properties
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        props.title, props.author, props.last_modified_by = self.title, self.brand, self.brand
        props.created = props.modified = now
        props.comments = ""
        _add_notes_master_id(self.prs)
        self.prs.save(path)
        for w in self.warnings:
            print(w)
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
