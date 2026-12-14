"""Inhouse report kit: the pdf skill's fonts, styles, page furniture and components for reportlab + matplotlib.

Works on reportlab 3.6 and later. Import it from the skill's folder:

    import sys; sys.path.insert(0, "/opt/inhouse/plugin/skills/pdf/scripts")
    from report_kit import Report, Markup

Every string a component takes is escaped before it goes into a Paragraph, so a value from data can't become markup.
Wrap your own markup in Markup("...") to keep it (only text you wrote, never a value from data).
"""
import os
import re
import tempfile
from datetime import date
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab import rl_config
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, CondPageBreak, Flowable, Frame, Image, KeepTogether, NextPageTemplate,
                                PageBreak, PageTemplate, Paragraph, Spacer, Table, TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents

# ---- palette: fixed neutrals and status colours; the accent is the brand's colour when one is given -------------------
INK, MUTED, LINE = "#101828", "#475467", "#E4E7EC"
PALE = "#B8C0CC"        # de-emphasised marks (1.8:1 on white: still visible, never the point)
ZEBRA = "#F6F7F9"
UP, DOWN = "#237A37", "#B42318"   # 5.4:1 and 6.6:1 on white: safe as text
DEFAULT_ACCENT = "#0F766E"        # deep teal, when no brand colour is known

# ---- fonts ------------------------------------------------------------------------------------------------------------
FONT_DIRS = ["/usr/share/fonts/truetype/crosextra", "/usr/share/fonts/truetype/liberation",
             "/usr/share/fonts/truetype/liberation2", "/usr/share/fonts", "/usr/local/share/fonts",
             os.path.expanduser("~/.fonts"), os.path.expanduser("~/Library/Fonts"), "/Library/Fonts"]
# family -> (regular, bold, italic, bold italic) file names
FAMILIES = {
    "Carlito": ("Carlito-Regular.ttf", "Carlito-Bold.ttf", "Carlito-Italic.ttf", "Carlito-BoldItalic.ttf"),
    "Liberation Sans": ("LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf",
                        "LiberationSans-BoldItalic.ttf"),
    "Caladea": ("Caladea-Regular.ttf", "Caladea-Bold.ttf", "Caladea-Italic.ttf", "Caladea-BoldItalic.ttf"),
    "Liberation Serif": ("LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf",
                         "LiberationSerif-BoldItalic.ttf"),
    "DejaVu Sans": ("DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf", "DejaVuSans-BoldOblique.ttf"),
}
SANS_ORDER = ["Carlito", "Liberation Sans", "DejaVu Sans"]
SERIF_ORDER = ["Caladea", "Liberation Serif"]
_index = None


def find_font_file(filename):
    """The full path of a font file by name: the runner's font folders first, then matplotlib's own DejaVu."""
    global _index
    if _index is None:
        _index = {}
        dirs = list(FONT_DIRS)
        try:
            import matplotlib
            dirs.append(os.path.join(matplotlib.get_data_path(), "fonts", "ttf"))
        except ImportError:
            pass
        for d in dirs:
            for root, _, files in os.walk(d):
                for f in files:
                    _index.setdefault(f, os.path.join(root, f))
    return _index.get(filename)


def family_files(family):
    """The four files of a family, or None when any is missing."""
    paths = [find_font_file(f) for f in FAMILIES[family]]
    return paths if all(paths) else None


def _register(family):
    """Register a family with reportlab (once) and return its four reportlab font names."""
    names = [family.replace(" ", "") + s for s in ("", "-Bold", "-Italic", "-BoldItalic")]
    if names[0] not in pdfmetrics.getRegisteredFontNames():
        paths = family_files(family)
        for n, p in zip(names, paths):
            pdfmetrics.registerFont(TTFont(n, p))
        pdfmetrics.registerFontFamily(names[0], normal=names[0], bold=names[1], italic=names[2], boldItalic=names[3])
    return names


def pick_family(order):
    for fam in order:
        if family_files(fam):
            return fam
    raise RuntimeError("No usable TTF family found from %s" % order)


class Markup(str):
    """Text you wrote that holds Paragraph markup (<b>, <i>, <br/>, the kit's arrows). Never wrap a value from data."""


def _txt(value):
    """Escape a value for a Paragraph unless it is Markup."""
    return value if isinstance(value, Markup) else escape(str(value))


def _hex(c):
    return colors.HexColor(c) if isinstance(c, str) else c


def _mix(c, weight, base="#FFFFFF"):
    """c blended into base: weight 0.08 is an 8% tint."""
    a, b = _hex(c), _hex(base)
    return colors.Color(b.red + (a.red - b.red) * weight, b.green + (a.green - b.green) * weight,
                        b.blue + (a.blue - b.blue) * weight)


def _luminance(c):
    c = _hex(c)
    f = lambda v: v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(c.red) + 0.7152 * f(c.green) + 0.0722 * f(c.blue)


def contrast(a, b):
    la, lb = sorted([_luminance(a), _luminance(b)], reverse=True)
    return (la + 0.05) / (lb + 0.05)


# ---- flowables --------------------------------------------------------------------------------------------------------
class _Bottom(Flowable):
    """Stacks its items from the bottom of the frame (a cover title sits low in its colour field)."""

    def __init__(self, items, gaps):
        Flowable.__init__(self)
        self.items, self.gaps = items, gaps

    def wrap(self, aw, ah):
        self._sizes = [it.wrap(aw, ah) for it in self.items]
        self._aw = aw
        return aw, ah - 1

    def draw(self):
        y = 0
        for i in range(len(self.items) - 1, -1, -1):  # gaps[i] is the space under item i
            self.items[i].drawOn(self.canv, 0, y)
            y += self._sizes[i][1] + (self.gaps[i - 1] if i else 0)


class _Rule(Flowable):
    def __init__(self, width, thickness, color, space_after=0):
        Flowable.__init__(self)
        self.width, self.thickness, self.color, self.space_after = width, thickness, color, space_after

    def wrap(self, aw, ah):
        return min(self.width, aw), self.thickness + self.space_after

    def draw(self):
        self.canv.setStrokeColor(self.color)
        self.canv.setLineWidth(self.thickness)
        y = self.space_after + self.thickness / 2
        self.canv.line(0, y, min(self.width, self._frame_width()), y)

    def _frame_width(self):
        return self.width


class _Doc(BaseDocTemplate):
    def __init__(self, *a, **k):
        self.report = k.pop("report")
        BaseDocTemplate.__init__(self, *a, **k)

    def beforeDocument(self):  # each layout pass (multiBuild runs several) starts its counts again
        self._outline_n, self._has_l0, self.page_fill = 0, False, {}

    def handle_keepWithNext(self, flowables):
        """Headings keep with what follows, a kept block (KeepTogether) included: reportlab's own rule skips those."""
        i = 0
        while i < len(flowables) and isinstance(flowables[i], Paragraph) and flowables[i].getKeepWithNext():
            i += 1
        if i and i < len(flowables) and isinstance(flowables[i], KeepTogether):
            heads, block = flowables[:i], flowables[i]
            mbe = getattr(self, "_multiBuildEdits", None)
            for f in heads:
                if mbe:
                    mbe((delattr, f, "keepWithNext"))
                f.__dict__["keepWithNext"] = 0
            del flowables[:i + 1]
            flowables.insert(0, KeepTogether(heads + list(block._content), maxHeight=block._maxHeight))
            return
        BaseDocTemplate.handle_keepWithNext(self, flowables)

    def afterFlowable(self, f):
        fr = self.frame
        if fr is not None and fr.id == "body":
            used = float((fr._y1 + fr._height - fr._y) / fr._height)
            self.page_fill[self.page] = max(self.page_fill.get(self.page, 0), used)
        level = getattr(f, "_outline", None)
        if level is None:
            return
        if level == 1 and not self._has_l0:
            level = 0
        self._has_l0 = self._has_l0 or level == 0
        self._outline_n += 1
        key = "s%d" % self._outline_n
        self.canv.bookmarkPage(key)
        self.canv.addOutlineEntry(f._outline_text, key, level=level, closed=False)
        if level == 0:
            self.notify("TOCEntry", (0, f._outline_text, self.page, key))


# ---- the report -------------------------------------------------------------------------------------------------------
class Report:
    """One document's fonts, colours, styles and components. Make one per PDF.

    accent: the brand's colour when the person, a brand fact or a team skill gives it; otherwise deep teal.
    display: "serif" (Caladea cover title and section headings over a Carlito body, the default) or "sans" (one
    family throughout, for a plainer operational sheet).
    """

    def __init__(self, accent=None, display="serif", pagesize=A4, margins=(64, 72, 64, 64)):
        self.accent = _hex(accent or DEFAULT_ACCENT)
        self.ink, self.muted, self.line = _hex(INK), _hex(MUTED), _hex(LINE)
        self.up, self.down, self.pale = _hex(UP), _hex(DOWN), _hex(PALE)
        self.tint = _mix(self.accent, 0.08)
        self.pagesize = pagesize
        self.left, self.top, self.right, self.bottom = margins
        self.width = pagesize[0] - self.left - self.right
        self.frame_height = pagesize[1] - self.top - self.bottom
        self.sans_family = pick_family(SANS_ORDER)
        self.sans = _register(self.sans_family)
        self.glyph_family = "DejaVu Sans"   # arrows and ticks the text faces lack
        self.glyphs = _register(self.glyph_family) if family_files(self.glyph_family) else self.sans
        self.display_family = pick_family(SERIF_ORDER) if display == "serif" else self.sans_family
        self.display = _register(self.display_family)
        rl_config.canvas_basefontname = self.sans[0]  # the canvas never opens on a Helvetica it would not embed
        self._chart_ready = False
        self._styles()
        self._toc = None

    # ---- type scale: 8.5 / 10.5 / 13 / 14.5 / 21 / 44 pt, nothing else ------------------------------------------------
    def _styles(self):
        reg, bold = self.sans[0], self.sans[1]
        dbold = self.display[1]
        # body measure: about 75 characters a line; charts, tables and KPI rows use the full width
        avg = pdfmetrics.stringWidth("the quick brown fox jumps over a lazy dog 12,480 orders", reg, 10.5) / 55
        self.measure_indent = max(0, self.width - 75 * avg)
        S = dict(fontName=reg, textColor=self.ink)
        ind = dict(rightIndent=self.measure_indent)
        self.s_cover_title = ParagraphStyle("cover_title", fontName=dbold, fontSize=44, leading=48, textColor=self.ink)
        self.s_cover_sub = ParagraphStyle("cover_sub", fontName=reg, fontSize=14.5, leading=20, textColor=self.ink)
        self.s_title = ParagraphStyle("title", fontName=dbold, fontSize=21, leading=26, textColor=self.ink, spaceAfter=4)
        self.s_h1 = ParagraphStyle("h1", fontName=dbold, fontSize=21, leading=26, textColor=self.ink, spaceBefore=26,
                                   spaceAfter=8, keepWithNext=1, **ind)
        self.s_h2 = ParagraphStyle("h2", fontName=bold, fontSize=14.5, leading=19.5, textColor=self.ink, spaceBefore=18,
                                   spaceAfter=4, keepWithNext=1, **ind)
        self.s_h3 = ParagraphStyle("h3", fontName=bold, fontSize=10.5, leading=16, textColor=self.ink, spaceBefore=10,
                                   spaceAfter=2, keepWithNext=1, **ind)
        self.s_body = ParagraphStyle("body", fontSize=10.5, leading=16, spaceAfter=8, **S, **ind)
        self.s_lead = ParagraphStyle("lead", fontSize=13, leading=19, spaceAfter=14, **S, **ind)
        self.s_small = ParagraphStyle("small", fontName=reg, fontSize=8.5, leading=12, textColor=self.muted)
        self.s_bullet = ParagraphStyle("bullet", parent=self.s_body, leftIndent=14, bulletIndent=2, spaceAfter=4,
                                       bulletFontName=reg, bulletFontSize=10.5)
        self.s_cell = ParagraphStyle("cell", fontSize=10.5, leading=14, **S)
        self.s_cell_num = ParagraphStyle("cell_num", parent=self.s_cell, alignment=TA_RIGHT)
        self.s_head = ParagraphStyle("head", fontName=bold, fontSize=8.5, leading=11, textColor=self.muted)
        self.s_head_num = ParagraphStyle("head_num", parent=self.s_head, alignment=TA_RIGHT)
        self.s_kpi = ParagraphStyle("kpi", fontName=bold, fontSize=21, leading=25, textColor=self.ink)

    def table_style(self, commands):
        """A TableStyle that starts from the kit's font: a Table's own default is a Helvetica the PDF won't embed."""
        return TableStyle([("FONT", (0, 0), (-1, -1), self.sans[0], 10.5)] + list(commands))

    def styles(self):
        """The styles by name, for your own Paragraphs: Paragraph(escape(str(v)), r.styles()["body"])."""
        return {k[2:]: v for k, v in vars(self).items() if k.startswith("s_")}

    # ---- glyphs -----------------------------------------------------------------------------------------------------
    def glyph(self, ch):
        """Markup for a symbol the text face lacks (▲ ▼ ✓), set in DejaVu Sans."""
        return Markup('<font name="%s">%s</font>' % (self.glyphs[0], escape(ch)))

    # ---- text -------------------------------------------------------------------------------------------------------
    def p(self, text, style="body"):
        return Paragraph(_txt(text), getattr(self, "s_" + style))

    def lead(self, text):
        """The two or three sentences that answer the question, under the summary heading."""
        return self.p(text, "lead")

    def bullets(self, items):
        return [Paragraph(_txt(t), self.s_bullet, bulletText="•") for t in items]

    def section(self, title, new_page=False):
        """A section heading (H1) after a page break, or a conditional one so it never sits alone at a page foot.
        Bookmarked in the PDF outline."""
        h = Paragraph(_txt(title), self.s_h1)
        h._outline, h._outline_text = 0, re.sub(r"<[^>]+>", "", str(title))
        # new_page breaks unless the page is still empty (so a contents page or cover never leaves a blank page)
        brk = CondPageBreak(self.frame_height - 2 if new_page else 160)
        return [brk, h]  # the H1's 26 pt space above is dropped at the top of a page

    def h2(self, title):
        """A finding heading inside a section. Bookmarked under its section."""
        h = Paragraph(_txt(title), self.s_h2)
        h._outline, h._outline_text = 1, re.sub(r"<[^>]+>", "", str(title))
        return h

    def keep(self, *items):
        """Keep a heading with what follows it."""
        flat = []
        for it in items:
            flat.extend(it if isinstance(it, list) else [it])
        return KeepTogether(flat)

    def title_block(self, title, meta):
        """For a one- or two-page document instead of a cover: title, one muted line of source and date."""
        return [Paragraph(_txt(title), self.s_title), Paragraph(_txt(meta), self.s_small), Spacer(1, 16)]

    # ---- summary pieces ---------------------------------------------------------------------------------------------
    def kpis(self, items):
        """A row of 3 or 4 key numbers. Each item: dict(label, value, change=None, base="", good="up", highlight=False).

        change is text with its sign ("+12.4%", "-3 pts"); the arrow follows the sign. good="up" colours a rise
        green, good="down" colours a fall green (refunds, costs), good=None keeps it muted (spend, sessions).
        """
        n = len(items)
        labels, values, deltas, style = [], [], [], [
            ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 14),
            ("TOPPADDING", (0, 0), (-1, 0), 9), ("TOPPADDING", (0, 1), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0), ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LINEABOVE", (0, 0), (-1, 0), 0.5, self.line)]
        for i, k in enumerate(items):
            labels.append(Paragraph(_txt(k["label"]), self.s_small))
            values.append(Paragraph(_txt(k["value"]), self.s_kpi))
            deltas.append(Paragraph(self._delta(k.get("change"), k.get("base", ""), k.get("good", "up")), self.s_small))
            if k.get("highlight"):
                style.append(("LINEABOVE", (i, 0), (i, 0), 2, self.accent))
        t = Table([labels, values, deltas], colWidths=[self.width / n] * n, hAlign="LEFT")
        t.setStyle(self.table_style(style))
        return KeepTogether([t, Spacer(1, 18)])

    def _delta(self, change, base, good):
        if change in (None, ""):
            return _txt(base)
        s = str(change).strip()
        sign = "up" if s[:1] == "+" else "down" if s[:1] in ("-", "−") else None
        if sign is None:
            return "%s %s" % (_txt(s), _txt(base))
        shown = s[1:] if s[:1] in "+-−" else s
        col = self.muted if good is None else (self.up if sign == good else self.down)
        arrow = self.glyph("▲" if sign == "up" else "▼")
        return '<font color="%s">%s %s</font> %s' % (col.hexval().replace("0x", "#"), arrow, _txt(shown), _txt(base))

    def findings(self, items):
        """Numbered findings, each (finding, so_what): the finding in bold, then what it means for the reader."""
        rows = [[Paragraph(str(i), ParagraphStyle("n", parent=self.s_lead, fontName=self.sans[1], spaceAfter=0)),
                 [Paragraph(_txt(f), ParagraphStyle("f", parent=self.s_body, fontName=self.sans[1], spaceAfter=2,
                                                     rightIndent=0)),
                  Paragraph(_txt(w), ParagraphStyle("w", parent=self.s_body, spaceAfter=0, rightIndent=0))]]
                for i, (f, w) in enumerate(items, 1)]
        t = Table(rows, colWidths=[26, self.width - 26 - self.measure_indent], hAlign="LEFT")
        t.setStyle(self.table_style([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                               ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 8),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("LINEBELOW", (0, 0), (-1, -2), 0.5, self.line)]))
        return t

    def callout(self, title, text):
        """The one key finding or recommendation in a pale accent panel: no border, no side stripe."""
        inner = [Paragraph(_txt(title), ParagraphStyle("ct", parent=self.s_body, fontName=self.sans[1], spaceAfter=3,
                                                       rightIndent=0)),
                 Paragraph(_txt(text), ParagraphStyle("cb", parent=self.s_body, spaceAfter=0, rightIndent=0))]
        t = Table([[inner]], colWidths=[self.width])
        t.setStyle(self.table_style([("BACKGROUND", (0, 0), (-1, -1), self.tint), ("LEFTPADDING", (0, 0), (-1, -1), 14),
                               ("RIGHTPADDING", (0, 0), (-1, -1), 14), ("TOPPADDING", (0, 0), (-1, -1), 12),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 12)]))
        return KeepTogether([Spacer(1, 4), t, Spacer(1, 14)])

    # ---- tables -----------------------------------------------------------------------------------------------------
    def table(self, header, rows, numeric=None, widths=None, total=None, zebra=False):
        """A quiet table: muted header over an accent rule, hairline rows, numbers right-aligned, optional bold total.

        numeric: one bool per column (found from the values when left out). widths: fractions of the text width
        (sized from the content when left out). Keep the body to about 15 rows; put the rest in an appendix.
        """
        ncol = len(header)
        body = [list(r) for r in rows] + ([list(total)] if total else [])
        if numeric is None:
            numeric = [i > 0 and all(_looks_numeric(r[i]) for r in rows) for i in range(ncol)]
        if widths is None:
            need = []
            for i in range(ncol):
                cells = [str(header[i])] + [str(r[i]) for r in body]
                w = max(pdfmetrics.stringWidth(c, self.sans[0], 10.5) for c in cells)
                need.append(min(w, 200) + 14)
            widths = [w / sum(need) for w in need]
        cells = [[Paragraph(_txt(h), self.s_head_num if numeric[i] else self.s_head) for i, h in enumerate(header)]]
        bold_num = ParagraphStyle("tn", parent=self.s_cell_num, fontName=self.sans[1])
        bold_txt = ParagraphStyle("tt", parent=self.s_cell, fontName=self.sans[1])
        for ri, r in enumerate(body):
            is_total = total and ri == len(body) - 1
            cells.append([Paragraph(_txt(v), (bold_num if numeric[i] else bold_txt) if is_total else
                                    (self.s_cell_num if numeric[i] else self.s_cell)) for i, v in enumerate(r)])
        t = Table(cells, colWidths=[w * self.width for w in widths], repeatRows=1, hAlign="LEFT", spaceAfter=14)
        st = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
              ("RIGHTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (-1, 0), (-1, -1), 0),
              ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
              ("BOTTOMPADDING", (0, 0), (-1, 0), 5), ("LINEBELOW", (0, 0), (-1, 0), 0.75, self.accent),
              ("LINEBELOW", (0, 1), (-1, -2 if total else -1), 0.5, self.line)]
        if zebra:
            st += [("BACKGROUND", (0, i), (-1, i), _hex(ZEBRA)) for i in range(2, len(cells), 2)]
            st += [("LEFTPADDING", (0, 0), (0, -1), 6)]
        if total:
            st.append(("LINEABOVE", (0, -1), (-1, -1), 0.75, self.ink))
        t.setStyle(self.table_style(st))
        return t

    # ---- charts -----------------------------------------------------------------------------------------------------
    def _chart_setup(self):
        if self._chart_ready:
            return
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib import font_manager
        fams = []
        for fam in (self.sans_family, self.glyph_family):
            paths = family_files(fam)
            if paths:
                for p in paths:
                    font_manager.fontManager.addfont(p)
                fams.append(font_manager.FontProperties(fname=paths[0]).get_name())
        plt.rcParams.update({
            "font.family": fams, "font.size": 8.5, "axes.titlesize": 8.5, "axes.labelsize": 8.5,
            "xtick.labelsize": 8.5, "ytick.labelsize": 8.5, "legend.fontsize": 8.5,
            "text.color": INK, "axes.labelcolor": MUTED, "xtick.color": MUTED, "ytick.color": MUTED,
            "axes.edgecolor": LINE, "axes.linewidth": 0.6, "axes.spines.top": False, "axes.spines.right": False,
            "axes.spines.left": False, "axes.grid": True, "axes.grid.axis": "y", "grid.color": LINE,
            "grid.linewidth": 0.6, "axes.axisbelow": True, "ytick.left": False, "xtick.major.size": 0,
            "legend.frameon": False, "figure.dpi": 100, "savefig.dpi": 220, "axes.unicode_minus": True,
            "axes.prop_cycle": plt.cycler(color=[self.accent.hexval().replace("0x", "#"), PALE]),
        })
        self._plt = plt
        self._chart_ready = True

    def figure(self, height=2.6, width=None):
        """A matplotlib figure exactly the text width (or `width` inches), so its 8.5 pt type prints at 8.5 pt."""
        self._chart_setup()
        fig, ax = self._plt.subplots(figsize=((width or self.width / 72), height), layout="constrained")
        return fig, ax

    def image(self, fig, name=None):
        """Save a figure as a PNG in $TMPDIR and return it as a flowable at its true size. Look at the PNG with Read."""
        folder = os.environ.get("TMPDIR") or tempfile.gettempdir()
        self._n_img = getattr(self, "_n_img", 0) + 1
        path = os.path.join(folder, name or "chart-%d.png" % self._n_img)
        w, h = fig.get_size_inches()
        fig.savefig(path, facecolor="white")
        self._plt.close(fig)
        img = Image(path, width=w * 72, height=h * 72)
        img.hAlign = "LEFT"
        img.png_path = path
        return img

    def bar_chart(self, labels, values, highlight=None, fmt="{:,.0f}", sort=True, height=None):
        """Horizontal bars, sorted, a value at each bar's end. The highlighted label(s) take the accent, the rest
        the pale tone. No highlight: all bars in the accent."""
        pairs = list(zip(labels, values))
        if sort:
            pairs.sort(key=lambda p: p[1])
        hl = set([highlight] if isinstance(highlight, str) else (highlight or []))
        fig, ax = self.figure(height or max(1.2, 0.32 * len(pairs) + 0.4))
        acc = self.accent.hexval().replace("0x", "#")
        cols = [acc if (not hl or l in hl) else PALE for l, _ in pairs]
        ys = range(len(pairs))
        ax.barh(list(ys), [v for _, v in pairs], color=cols, height=0.62)
        ax.set_yticks(list(ys), [str(l) for l, _ in pairs], color=INK)
        ax.grid(False)
        ax.spines["bottom"].set_visible(False)
        ax.set_xticks([])
        top = max(v for _, v in pairs) if pairs else 1
        for y, (l, v) in zip(ys, pairs):
            ax.text(v + top * 0.01, y, fmt.format(v), va="center", ha="left", color=INK,
                    fontweight="bold" if l in hl else "normal")
        ax.set_xlim(0, top * 1.14)
        return self.image(fig)

    def line_chart(self, x, series, highlight=None, fmt="{:,.0f}", height=2.6, zero=True):
        """Lines with their names at the right end, no legend. The highlighted series takes the accent; the rest pale.
        series: {name: [values]} in the order of x."""
        fig, ax = self.figure(height)
        acc = self.accent.hexval().replace("0x", "#")
        ends = []
        for name, ys in series.items():
            on = highlight is None or name == highlight
            col = acc if on else PALE
            ax.plot(range(len(x)), ys, color=col, linewidth=2.0 if on else 1.4, zorder=3 if on else 2,
                    solid_capstyle="round")
            ax.plot([len(x) - 1], [ys[-1]], "o", color=col, markersize=3.5, zorder=3)
            ends.append([ys[-1], name, col if on else MUTED, on])
        ax.set_xticks(range(len(x)), [str(v) for v in x])
        ax.yaxis.set_major_formatter(self._plt.FuncFormatter(lambda v, _: fmt.format(v)))
        ax.yaxis.set_major_locator(self._plt.MaxNLocator(4))
        if zero:
            ax.set_ylim(bottom=0)
        lo, hi = ax.get_ylim()
        gap = (hi - lo) * 0.075  # nudge end labels apart so they never overlap
        ends.sort()
        for i in range(1, len(ends)):
            ends[i][0] = max(ends[i][0], ends[i - 1][0] + gap)
        for yv, name, col, on in ends:
            ax.text(len(x) - 1 + 0.15, yv, "%s" % name, va="center", ha="left", color=col,
                    fontweight="bold" if on and highlight else "normal")
        ax.set_xlim(-0.2, len(x) - 1 + 0.25 + 0.012 * max(len(n) for n in series) * len(x))
        return self.image(fig)

    def chart(self, heading, subtitle, image, source):
        """A chart block kept on one page: the finding as the heading (None when the section heading above already
        says it), a muted line with units, the chart, the source."""
        head = [self.h2(heading)] if heading else []
        return KeepTogether(head + [Paragraph(_txt(subtitle), self.s_small), Spacer(1, 6), image,
                             Spacer(1, 4), Paragraph(_txt(source), self.s_small), Spacer(1, 6)])

    # ---- contents (long reports) ------------------------------------------------------------------------------------
    def contents(self):
        """A contents list of the sections. Use it in reports of 8 pages or more, right after the cover."""
        toc = TableOfContents()
        toc.tableStyle = self.table_style([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0)])
        toc.dotsMinLevel = 0
        toc.levelStyles = [ParagraphStyle("toc0", fontName=self.sans[0], fontSize=10.5, leading=20,
                                          textColor=self.ink, rightIndent=self.measure_indent)]
        self._toc = toc
        return [Paragraph("Contents", self.s_h1), toc, PageBreak()]

    # ---- page furniture and build -----------------------------------------------------------------------------------
    def build(self, path, story, *, title, subject, brand, period, cover=None, made=None):
        """Lay out and save the PDF with metadata, a running header and a "page x / n" footer.

        cover: dict(title=..., subtitle=..., style="field" or "rule") for reports of 3 or more pages; the header and
        footer are hidden on it. Leave it out for a one- or two-pager and start the story with title_block().
        Returns dict(pages=..., last_page_fill=...): fill is the share of the last page's text area in use.
        """
        made = made or date.today()
        meta = dict(title=title, subject=subject, brand=brand, period=period, made=made)
        full = list(story)
        if cover:
            full = self._cover_story(cover, meta) + full
        total = None
        for _ in range(2):  # pass 1 counts the pages for "x / n"; pass 2 writes the file
            out = BytesIO() if total is None else path
            doc = self._doc(out, meta, cover, total)
            if self._toc is not None:
                doc.multiBuild(list(full))
            else:
                doc.build(list(full))
            if total is None:
                total = doc.page
                _reset_keep(full)
        pages = doc.page
        fill = round(doc.page_fill.get(pages, 0), 2)
        return {"pages": pages, "last_page_fill": fill}

    def _doc(self, out, meta, cover, total):
        W, H = self.pagesize
        doc = _Doc(out, report=self, pagesize=self.pagesize, leftMargin=self.left, rightMargin=self.right,
                   topMargin=self.top, bottomMargin=self.bottom, title=meta["title"], author=meta["brand"],
                   subject=meta["subject"], creator=meta["brand"], initialFontName=self.sans[0],
                   displayDocTitle=1, lang="en")
        body = Frame(self.left, self.bottom, self.width, H - self.top - self.bottom, id="body",
                     leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)

        def on_body(canv, d):
            canv.saveState()
            canv.setFont(self.sans[0], 8.5)
            canv.setFillColor(self.muted)
            y = H - self.top + 30
            if cover or d.page > 1:  # without a cover, page 1 carries the title block instead
                canv.drawString(self.left, y, meta["title"])
                canv.drawRightString(W - self.right, y, meta["period"])
                canv.setStrokeColor(self.line)
                canv.setLineWidth(0.5)
                canv.line(self.left, y - 7, W - self.right, y - 7)
            canv.drawString(self.left, self.bottom - 34, meta["brand"])
            if total != 1:
                canv.drawRightString(W - self.right, self.bottom - 34, "%d / %s" % (d.page, total or "99"))
            if d.page == 1 and total and total > 2:
                canv.showOutline()
            canv.restoreState()

        templates = []
        if cover:
            field = cover.get("style", "field") == "field"
            fh = H * 0.42
            if field:
                fr = Frame(self.left, H - fh + 40, self.width, fh - 80, id="cover", leftPadding=0, rightPadding=0,
                           topPadding=0, bottomPadding=0)
            else:
                fr = Frame(self.left, H * 0.45, self.width, H * 0.55 - self.top - 40, id="cover", leftPadding=0,
                           rightPadding=0, topPadding=0, bottomPadding=0)

            def on_cover(canv, d):
                canv.saveState()
                if field:
                    canv.setFillColor(self.accent)
                    canv.rect(0, H - fh, W, fh, stroke=0, fill=1)
                canv.setFillColor(self.ink)
                canv.setFont(self.sans[1], 8.5)
                y = self.bottom + 10
                canv.drawString(self.left, y + 26, meta["brand"])
                canv.setFont(self.sans[0], 8.5)
                canv.setFillColor(self.muted)
                canv.drawString(self.left, y + 13, meta["period"])
                canv.drawString(self.left, y, "Prepared %s" % _day(meta["made"]))
                if total and total > 2:
                    canv.showOutline()
                canv.restoreState()

            templates.append(PageTemplate("cover", [fr], onPage=on_cover))
        templates.append(PageTemplate("body", [body], onPage=on_body))
        doc.addPageTemplates(templates)
        return doc

    def _cover_story(self, cover, meta):
        field = cover.get("style", "field") == "field"
        on = self.on_accent() if field else self.ink
        ts = ParagraphStyle("ct", parent=self.s_cover_title, textColor=on)
        ss = ParagraphStyle("cs", parent=self.s_cover_sub, textColor=on if field else self.muted)
        items = [Paragraph(_txt(cover["title"]), ts)]
        gaps = [0]
        if cover.get("subtitle"):
            items.append(Paragraph(_txt(cover["subtitle"]), ss))
            gaps = [14, 0]
        if not field:
            items.insert(0, _Rule(56, 3, self.accent))
            gaps.insert(0, 22)
        return [_Bottom(items, gaps), NextPageTemplate("body"), PageBreak()]

    def on_accent(self):
        """White or ink, whichever reads on the accent (4.5:1 or better)."""
        return colors.white if contrast(self.accent, colors.white) >= 4.5 else self.ink


def _reset_keep(flowables):
    """Undo the keep-with-next marks a layout pass leaves on the story's flowables, so the next pass lays out alike."""
    for f in flowables:
        f.__dict__.pop("keepWithNext", None)
        if isinstance(f, KeepTogether):
            _reset_keep(f._content)


def _day(d):
    return "%d %s %d" % (d.day, d.strftime("%b"), d.year)


_NUM = re.compile(r"^[+\-−]?[€$£]?\s?[\d.,]+\s?(%|k|m|pts?|x|×|d|days)?$", re.I)


def _looks_numeric(v):
    s = str(v).strip()
    return s in ("", "—", "-") or bool(_NUM.match(s))


# ---- number formats ---------------------------------------------------------------------------------------------------
def money(v, symbol="€", decimals=0):
    """€12,480 (sign before the symbol: -€320)."""
    s = "{:,.{d}f}".format(abs(v), d=decimals)
    return ("-" if v < 0 else "") + symbol + s


def pct(v, decimals=1, signed=False):
    """0.124 -> 12.4%; signed adds + for rises."""
    s = "{:.{d}f}%".format(v * 100, d=decimals)
    return ("+" + s) if signed and v > 0 else s


def change(curr, prev, decimals=1):
    """The signed % change for a KPI ("+12.4%"), or None when the base is too small to mean anything (under 5)."""
    if prev is None or abs(prev) < 5:
        return None
    return pct((curr - prev) / abs(prev), decimals, signed=True)
