"""reportkit: designed PDF reports and one-pagers with reportlab and matplotlib (reportlab 3.6 or later).

    import sys; sys.path.insert(0, "<skill folder>/scripts")
    from reportkit import Report, Markup, money, pct, change

Every string a component takes is escaped before it goes into a Paragraph, so a value from data can't become markup.
Wrap markup you wrote yourself in Markup("..."), never a value from data.

Written by Inhouse; sources in the NOTICE beside this skill.
"""
import os
import re
import sys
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
from reportlab.platypus import (BaseDocTemplate, CondPageBreak, Flowable, Frame, FrameBreak, Image, KeepTogether, NextPageTemplate,
                                PageBreak, PageTemplate, Paragraph, Spacer, Table, TableStyle)
from reportlab.platypus.tableofcontents import TableOfContents

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import chart_clashes  # noqa: E402
from palette import WHITE, Palette  # noqa: E402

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
MADE_BY = "Inhouse reportkit"      # the PDF's creator property; check_pdf.py reads it to know the charts are pictures

class Report:
    """One document's fonts, colours, styles and components. Make one per PDF.

    palette: the colours from your plan, {"accent": ..., "support": ..., "ink": ..., "ground": ...} (palette.py says what
    each does; accent is the least). display: "sans" (one family throughout) or "serif" (Caladea titles over a Carlito
    body, for a narrative report).
    """

    def __init__(self, palette, display="sans", pagesize=A4, margins=(72, 72, 72, 64)):
        self.p_ = Palette(palette)
        for k in ("page", "ink", "muted", "line", "pale", "prev", "wash", "accent", "mark", "good", "bad"):
            setattr(self, k, _hex(self.p_.light[k]))
        self.field, self.on_field, self.on_soft = _hex(self.p_.field), _hex(self.p_.on_field), _hex(self.p_.on_field_soft)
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

    # ---- type scale: 8.5 / 11 / 14 / 21 / 30 / 44 pt, nothing else. Text, tables and charts share both edges
    def _styles(self):
        reg, bold = self.sans[0], self.sans[1]
        dbold = self.display[1]
        S = dict(fontName=reg, textColor=self.ink)
        self.s_cover_title = ParagraphStyle("cover_title", fontName=dbold, fontSize=44, leading=48, textColor=self.ink)
        self.s_cover_sub = ParagraphStyle("cover_sub", fontName=reg, fontSize=14, leading=20, textColor=self.ink)
        self.s_title = ParagraphStyle("title", fontName=dbold, fontSize=21, leading=26, textColor=self.ink, spaceAfter=4)
        self.s_h1 = ParagraphStyle("h1", fontName=dbold, fontSize=21, leading=26, textColor=self.ink, spaceBefore=26,
                                   spaceAfter=8, keepWithNext=1)
        self.s_h2 = ParagraphStyle("h2", fontName=bold, fontSize=14, leading=19, textColor=self.ink, spaceBefore=18,
                                   spaceAfter=4, keepWithNext=1)
        self.s_h3 = ParagraphStyle("h3", fontName=bold, fontSize=11, leading=16.5, textColor=self.ink, spaceBefore=10,
                                   spaceAfter=2, keepWithNext=1)
        self.s_body = ParagraphStyle("body", fontSize=11, leading=16.5, spaceAfter=8, **S)
        self.s_lead = ParagraphStyle("lead", fontSize=14, leading=20, spaceAfter=14, **S)
        self.s_small = ParagraphStyle("small", fontName=reg, fontSize=8.5, leading=12, textColor=self.muted)
        self.s_bullet = ParagraphStyle("bullet", parent=self.s_body, leftIndent=14, bulletIndent=2, spaceAfter=4,
                                       bulletFontName=reg, bulletFontSize=11)
        self.s_cell = ParagraphStyle("cell", fontSize=11, leading=14.5, **S)
        self.s_cell_num = ParagraphStyle("cell_num", parent=self.s_cell, alignment=TA_RIGHT)
        self.s_head = ParagraphStyle("head", fontName=bold, fontSize=8.5, leading=11, textColor=self.muted)
        self.s_head_num = ParagraphStyle("head_num", parent=self.s_head, alignment=TA_RIGHT)
        self.s_kpi = ParagraphStyle("kpi", fontName=bold, fontSize=21, leading=25, textColor=self.ink)
        self.s_lead_kpi = ParagraphStyle("lead_kpi", fontName=bold, fontSize=30, leading=33, textColor=self.mark)

    def table_style(self, commands):
        """A TableStyle that starts from the kit's font: a Table's own default is a Helvetica the PDF won't embed."""
        return TableStyle([("FONT", (0, 0), (-1, -1), self.sans[0], 11)] + list(commands))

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
        """2 to 4 key numbers. The first is the lead (the one the answer is about) and prints larger.

        Each: dict(label, value, change=None, base="", good="up"). change is text with its sign ("+12.4%", "-3 pts");
        good="up" colours a rise green, "down" a fall (refunds, costs), None gives no verdict (spend, sessions).
        """
        n = len(items)
        if not 2 <= n <= 4:
            raise ValueError("kpis: 2 to 4 numbers, got %d" % n)
        shares = [1.5] + [1] * (n - 1)
        widths = [self.width * w / sum(shares) for w in shares]
        for i, k in enumerate(items):
            st = self.s_kpi if i else self.s_lead_kpi
            need = pdfmetrics.stringWidth(str(k["value"]), st.fontName, st.fontSize)
            if need > (widths[i] - 12) * 0.95:
                raise ValueError("kpis: %s is %d pt wide and its column has %d: use a compact value" % (k["value"], need, widths[i] - 12))
        cells = [[Paragraph(_txt(k["label"]), self.s_small) for k in items],
                 [Paragraph(_txt(k["value"]), self.s_kpi if i else self.s_lead_kpi) for i, k in enumerate(items)],
                 [Paragraph(self._delta(k.get("change"), k.get("base", ""), k.get("good", "up")), self.s_small) for k in items]]
        t = Table(cells, colWidths=widths, hAlign="LEFT")
        t.setStyle(self.table_style([
            ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 12), ("TOPPADDING", (0, 0), (-1, 0), 9),
            ("TOPPADDING", (0, 1), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 0), ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
            ("LINEABOVE", (0, 0), (-1, 0), 1.5, self.mark)]))
        return KeepTogether([t, Spacer(1, 18)])

    def _delta(self, change, base, good):
        if change in (None, ""):
            return _txt(base)
        s = str(change).strip()
        sign = "up" if s[:1] == "+" else "down" if s[:1] in ("-", "−") else None
        if sign is None:
            return "%s %s" % (_txt(s), _txt(base))
        shown = s[1:] if s[:1] in "+-−" else s
        col = self.muted if good is None else (self.good if sign == good else self.bad)
        arrow = self.glyph("▲" if sign == "up" else "▼")
        return '<font color="%s">%s %s</font> %s' % (col.hexval().replace("0x", "#"), arrow, _txt(shown), _txt(base))

    def findings(self, items):
        """2 to 4 findings, each (finding, so_what): the finding in bold, then what it means for the reader."""
        bold = ParagraphStyle("f", parent=self.s_body, fontName=self.sans[1], spaceAfter=1)
        rest = ParagraphStyle("w", parent=self.s_body, spaceAfter=0)
        t = Table([[[Paragraph(_txt(f), bold), Paragraph(_txt(w), rest)]] for f, w in items], colWidths=[self.width], hAlign="LEFT")
        t.setStyle(self.table_style([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("TOPPADDING", (0, 0), (-1, -1), 8),
                                     ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("LINEABOVE", (0, 1), (-1, -1), 0.5, self.line)]))
        return t

    def callout(self, title, text):
        """The one recommendation, on a pale panel: no border, no side stripe. One per document."""
        inner = [Paragraph(_txt(title), ParagraphStyle("ct", parent=self.s_body, fontName=self.sans[1], spaceAfter=3)),
                 Paragraph(_txt(text), ParagraphStyle("cb", parent=self.s_body, spaceAfter=0))]
        t = Table([[inner]], colWidths=[self.width])
        t.setStyle(self.table_style([("BACKGROUND", (0, 0), (-1, -1), self.wash), ("LEFTPADDING", (0, 0), (-1, -1), 14), ("RIGHTPADDING", (0, 0), (-1, -1), 14),
                                     ("TOPPADDING", (0, 0), (-1, -1), 12), ("BOTTOMPADDING", (0, 0), (-1, -1), 12)]))
        return KeepTogether([Spacer(1, 6), t, Spacer(1, 14)])

    # ---- tables -----------------------------------------------------------------------------------------------------
    def table(self, header, rows, numeric=None, widths=None, total=None):
        """A quiet table: muted header over an ink rule, hairline rows, numbers right-aligned, optional bold total.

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
                w = max(pdfmetrics.stringWidth(c, self.sans[0], 11) for c in cells)
                need.append(min(w, 200) + 12)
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
              ("BOTTOMPADDING", (0, 0), (-1, 0), 5), ("LINEBELOW", (0, 0), (-1, 0), 0.75, self.ink),
              ("LINEBELOW", (0, 1), (-1, -2 if total else -1), 0.5, self.line)]
        if total:
            st.append(("LINEABOVE", (0, -1), (-1, -1), 0.75, self.ink))
        short = len(cells) <= 9
        if not short:       # a longer table may break, but never with one or two rows alone
            st += [("NOSPLIT", (0, 0), (-1, 3)), ("NOSPLIT", (0, len(cells) - 4), (-1, -1))]
        t.setStyle(self.table_style(st))
        return KeepTogether([t]) if short else t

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
            "text.color": self.p_.light["ink"], "axes.labelcolor": self.p_.light["muted"], "xtick.color": self.p_.light["muted"], "ytick.color": self.p_.light["muted"],
            "axes.edgecolor": self.p_.light["line"], "axes.linewidth": 0.6, "axes.spines.top": False, "axes.spines.right": False,
            "axes.spines.left": False, "axes.grid": True, "axes.grid.axis": "y", "grid.color": self.p_.light["line"],
            "grid.linewidth": 0.6, "axes.axisbelow": True, "ytick.left": False, "xtick.major.size": 0,
            "legend.frameon": False, "axes.facecolor": self.p_.light["page"], "figure.facecolor": self.p_.light["page"], "figure.dpi": 100, "savefig.dpi": 220, "axes.unicode_minus": True,
            "axes.prop_cycle": plt.cycler(color=self.p_.series(5)),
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
        for clash in chart_clashes(fig):
            print("WARN chart %s: %s" % (os.path.basename(path), clash))
        fig.savefig(path, facecolor=self.p_.light["page"])
        self._plt.close(fig)
        img = Image(path, width=w * 72, height=h * 72)
        img.hAlign = "LEFT"
        img.png_path = path
        return img

    def bar_chart(self, labels, values, highlight=None, fmt="{:,.0f}", sort=True, height=None, limit=None):
        """Horizontal bars, sorted, a value at each bar's end. The highlighted label(s) take the main colour, the rest
        the pale tone. limit: (value, "Break-even €2.50") draws one line through the bars."""
        pairs = list(zip(labels, values))
        if sort:
            pairs.sort(key=lambda p: p[1])
        hl = set([highlight] if isinstance(highlight, str) else (highlight or []))
        fig, ax = self.figure(height or max(1.2, 0.32 * len(pairs) + 0.4))
        acc = self.p_.light["mark"]
        cols = [acc if (not hl or l in hl) else self.p_.light["pale"] for l, _ in pairs]
        ys = range(len(pairs))
        ax.barh(list(ys), [v for _, v in pairs], color=cols, height=0.62)
        ax.set_yticks(list(ys), [str(l) for l, _ in pairs], color=self.p_.light["ink"])
        ax.grid(False)
        ax.spines["bottom"].set_visible(False)
        ax.set_xticks([])
        top = max([v for _, v in pairs] + [limit[0] if limit else 0]) or 1
        for y, (l, v) in zip(ys, pairs):
            ax.text(v + top * 0.01, y, fmt.format(v), va="center", ha="left", color=self.p_.light["ink"],
                    fontweight="bold" if l in hl else "normal")
        if limit:
            ax.axvline(limit[0], color=self.p_.light["ink"], linewidth=1)
            ax.annotate(limit[1], (limit[0], 1), xycoords=("data", "axes fraction"), xytext=(3, 0), textcoords="offset points", va="bottom")
        ax.set_xlim(0, top * 1.14)
        return self.image(fig)

    def line_chart(self, x, series, highlight=None, fmt="{:,.0f}", height=2.6, zero=True, partial_from=None):
        """Lines with their names at the right end, no legend. The highlighted series takes the main colour; the rest pale.
        series: {name: [values]} in the order of x. Dashed means unfinished or projected only, from index partial_from."""
        fig, ax = self.figure(height)
        acc = self.p_.light["mark"]
        ends = []
        for name, ys in series.items():
            on = highlight is None or name == highlight
            col = acc if on else self.p_.light["pale"]
            cut = len(x) if partial_from is None else partial_from
            ax.plot(range(cut), ys[:cut], color=col, linewidth=2.0 if on else 1.4, zorder=3 if on else 2, solid_capstyle="round")
            if cut < len(x):
                ax.plot(range(cut - 1, len(x)), ys[cut - 1:], color=col, linewidth=2.0 if on else 1.4, linestyle=(0, (1, 1.8)), zorder=3 if on else 2)
            ax.plot([len(x) - 1], [ys[-1]], "o", color=col, markersize=3.5, zorder=3)
            ends.append([ys[-1], name, self.p_.light["ink" if on else "muted"], on])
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
        toc.levelStyles = [ParagraphStyle("toc0", fontName=self.sans[0], fontSize=11, leading=21,
                                          textColor=self.ink)]
        self._toc = toc
        return [Paragraph("Contents", self.s_h1), toc, PageBreak()]

    # ---- page furniture and build -----------------------------------------------------------------------------------
    def build(self, path, story, *, title, subject, brand, period, cover=None, made=None):
        """Lay out and save the PDF with metadata, a running header and a "page x / n" footer.

        cover: dict(title=, subtitle=, answer=, kpis=[...]) for reports of 5 or more pages. It is a first page that
        already answers, not a poster: the title on a field of colour, then the answer and its numbers. Shorter
        reports start the story with title_block().
        Returns dict(pages=..., last_page_fill=...): fill is the share of the last page's text area in use.
        """
        made = made or date.today()
        if cover and not (cover.get("answer") and cover.get("kpis")):
            raise ValueError("a cover needs answer= and kpis=: a title alone leaves most of the page empty")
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
        if cover and pages < 5:
            print("WARN  a cover on a %d-page report is a page of delay: use title_block()" % pages)
        fill = round(doc.page_fill.get(pages, 0), 2)
        return {"pages": pages, "last_page_fill": fill}

    def _doc(self, out, meta, cover, total):
        W, H = self.pagesize
        doc = _Doc(out, report=self, pagesize=self.pagesize, leftMargin=self.left, rightMargin=self.right,
                   topMargin=self.top, bottomMargin=self.bottom, title=meta["title"], author=meta["brand"],
                   subject=meta["subject"], creator=MADE_BY, initialFontName=self.sans[0],
                   displayDocTitle=1, lang="en")
        body = Frame(self.left, self.bottom, self.width, H - self.top - self.bottom, id="body",
                     leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)

        def paint(canv):        # a page colour other than white; white stays unprinted
            if self.p_.ground != WHITE:
                canv.setFillColor(self.page)
                canv.rect(0, 0, W, H, stroke=0, fill=1)

        def on_body(canv, d):
            canv.saveState()
            paint(canv)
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
            fh = H * 0.5
            up = Frame(self.left, H - fh + 40, self.width, fh - 80, id="cover", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
            low = Frame(self.left, self.bottom + 50, self.width, H - fh - self.bottom - 50 - 44, id="answer", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)

            def on_cover(canv, d):
                canv.saveState()
                paint(canv)
                canv.setFillColor(self.field)
                canv.rect(0, H - fh, W, fh, stroke=0, fill=1)
                canv.setFillColor(self.ink)
                canv.setFont(self.sans[1], 8.5)
                canv.drawString(self.left, self.bottom - 34, meta["brand"])
                canv.setFont(self.sans[0], 8.5)
                canv.setFillColor(self.muted)
                canv.drawRightString(W - self.right, self.bottom - 34, "%s. Prepared %s" % (meta["period"], _day(meta["made"])))
                if total and total > 2:
                    canv.showOutline()
                canv.restoreState()

            templates.append(PageTemplate("cover", [up, low], onPage=on_cover))
        templates.append(PageTemplate("body", [body], onPage=on_body))
        doc.addPageTemplates(templates)
        return doc

    def _cover_story(self, cover, meta):
        big = ParagraphStyle("cl", parent=self.s_title, fontName=self.sans[0], fontSize=21, leading=28, spaceAfter=30)
        items = [Paragraph(_txt(cover["title"]), ParagraphStyle("ct", parent=self.s_cover_title, textColor=self.on_field))]
        if cover.get("subtitle"):
            items.append(Paragraph(_txt(cover["subtitle"]), ParagraphStyle("cs", parent=self.s_cover_sub, textColor=self.on_soft)))
        return [_Bottom(items, [14, 0]), FrameBreak(), Paragraph(_txt(cover["answer"]), big), self.kpis(cover["kpis"]),
                NextPageTemplate("body"), PageBreak()]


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
    return ("−" if v < 0 else "") + symbol + s


def pct(v, decimals=1, signed=False):
    """0.124 -> 12.4%; signed adds + for rises."""
    s = "{:.{d}f}%".format(v * 100, d=decimals)
    return ("+" + s) if signed and v > 0 else s


def change(curr, prev, decimals=1, counts=None):
    """The signed % change for a KPI ("+12.4%"), or None when it would mislead: no earlier value, or a count under 5
    (write "was 2" as the base). Ratios and money keep their percentage; counts=None asks whether both are ints."""
    if counts is None:
        counts = all(isinstance(v, int) or type(v).__name__.startswith(("int", "uint")) for v in (curr, prev))
    if not prev or (counts and abs(prev) < 5):
        return None
    return pct((curr - prev) / abs(prev), decimals, signed=True)
