"""Check a finished PDF before you hand it over. Deterministic: reads the file with pypdf, never renders it.

    python3 check_pdf.py outputs/report.pdf --pages 4

Errors (exit 1): page count off the plan, no title in the file's properties, a character the font has no glyph for
(prints as a box), text outside the page or under 8 pt, a last page under 25% full, a cover that is mostly empty, a
heading left alone at the foot of a page. Warnings: fonts that aren't embedded, text closer than 24 pt to the paper's
edge, a middle page under 60% full, a page of numbers with no chart.
Works with pypdf 3.4 and later.
"""
import argparse
import os
import re
import sys
from collections import Counter

from pypdf import PdfReader
from pypdf.generic import ContentStream
from reportlab.pdfbase.pdfmetrics import stringWidth

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from reportkit import FAMILIES, MADE_BY, find_font_file  # noqa: E402

STANDARD_14 = ("Helvetica", "Times", "Courier", "Symbol", "ZapfDingbats")
DEFAULT_META = {"untitled", "anonymous", "unspecified", "unknown", "(anonymous)", "(unspecified)"}


def kit_fonts():
    """PostScript name -> file for every face of the kit's families on this machine (an embedded font carries it)."""
    from fontTools.ttLib import TTFont
    out = {}
    for files in FAMILIES.values():
        for f in files:
            path = find_font_file(f)
            if path:
                ps = TTFont(path, lazy=True)["name"].getDebugName(6)
                if ps:
                    out[ps] = path
    return out


KIT_FONTS = kit_fonts()


def mul(a, b):
    """3x3 affine product of two [a b c d e f] matrices: a then b."""
    return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
            a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]


class FontInfo:
    """Widths and glyph coverage of an embedded kit font, read from its TTF file with fontTools."""
    cache = {}

    @classmethod
    def get(cls, base):
        if base not in cls.cache:
            cls.cache[base] = None
            path = KIT_FONTS.get(base)
            if path:
                from fontTools.ttLib import TTFont
                f = TTFont(path, lazy=True)
                cls.cache[base] = (f.getBestCmap(), f["hmtx"].metrics, f["head"].unitsPerEm)
        return cls.cache[base]


def base_name(font):
    name = str(font.get("/BaseFont", "")).lstrip("/")
    return name.split("+", 1)[1] if "+" in name else name


def fonts_of(resources, seen):
    """Every font dict reachable from a resources dict (through form XObjects too)."""
    if not resources:
        return
    resources = resources.get_object()
    fonts = resources.get("/Font")
    if fonts:
        for ref in fonts.get_object().values():
            f = ref.get_object()
            if id(f) not in seen:
                seen.add(id(f))
                yield f
    xobjs = resources.get("/XObject")
    if xobjs:
        for ref in xobjs.get_object().values():
            x = ref.get_object()
            if x.get("/Subtype") == "/Form" and id(x) not in seen:
                seen.add(id(x))
                yield from fonts_of(x.get("/Resources"), seen)


def embedded(font):
    if font.get("/Subtype") == "/Type0":
        font = font["/DescendantFonts"][0].get_object()
    desc = font.get("/FontDescriptor")
    if not desc:
        return False
    desc = desc.get_object()
    return any(k in desc for k in ("/FontFile", "/FontFile2", "/FontFile3"))


def image_boxes(page, reader):
    """(x0, y0, x1, y1) of every image or form drawn on the page, from the content stream's cm/Do operators."""
    out, stack, ctm = [], [], [1, 0, 0, 1, 0, 0]
    xobjs = (page.get("/Resources") or {}).get("/XObject")
    xobjs = xobjs.get_object() if xobjs else {}
    try:
        ops = ContentStream(page.get_contents(), reader).operations
    except Exception as e:  # an unreadable stream is a real problem: say so
        raise SystemExit("ERROR: page content can't be read: %s" % e)
    for operands, op in ops:
        if op == b"q":
            stack.append(ctm)
        elif op == b"Q":
            ctm = stack.pop() if stack else [1, 0, 0, 1, 0, 0]
        elif op == b"cm":
            ctm = mul([float(v) for v in operands], ctm)
        elif op == b"Do":
            x = xobjs.get(operands[0])
            if x is None:
                continue
            x = x.get_object()
            if x.get("/Subtype") == "/Image":
                box = (0, 0, 1, 1)
                m = ctm
            else:
                box = [float(v) for v in x.get("/BBox", [0, 0, 0, 0])]
                m = mul([float(v) for v in x.get("/Matrix", [1, 0, 0, 1, 0, 0])], ctm)
            pts = [(box[0], box[1]), (box[2], box[1]), (box[0], box[3]), (box[2], box[3])]
            tp = [(m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]) for px, py in pts]
            out.append((min(p[0] for p in tp), min(p[1] for p in tp), max(p[0] for p in tp), max(p[1] for p in tp)))
    return out


def text_runs(page):
    """(x, y, x_end, size, font base name, text) for every text run on the page."""
    runs, start = [], []

    # pypdf 3.4 hands a run to the visitor only once the cursor has moved on, with the new position, so keep the
    # position each run was first drawn at
    def before(op, operands, cm, tm):
        if op in (b"Tj", b"TJ") and not start:
            start.append(mul([float(v) for v in tm], [float(v) for v in cm]))

    def visit(text, cm, tm, font, size):
        if not text:
            return
        m = start.pop() if start else mul([float(v) for v in tm], [float(v) for v in cm])
        if not text.strip() or font is None:
            return
        scale = (m[0] ** 2 + m[1] ** 2) ** 0.5
        eff = float(size or 0) * scale
        base = base_name(font)
        info = FontInfo.get(base)
        if info:
            cmap, hmtx, upm = info
            # spaces at the ends are word spacing some writers emit as text: they don't move the ink
            adv = max(sum(hmtx.get(cmap.get(ord(ch), ".notdef"), (0, 0))[0] for ch in ln.strip())
                      for ln in text.split("\n"))
            width = adv / upm * eff
        else:
            face = ("Helvetica" if re.match("Arial|Helvetica|Liberation ?Sans", base) else "Times" if re.match("Times|Liberation ?Serif", base) else None)
            bold = "Bold" in base
            face = {"Helvetica": "Helvetica-Bold" if bold else "Helvetica", "Times": "Times-Bold" if bold else "Times-Roman"}.get(face)
            width = max(stringWidth(ln.strip(), face, eff) if face else 0.5 * eff * len(ln) for ln in text.split("\n"))
        runs.append((m[4], m[5], m[4] + width, eff, base, text.rstrip("\n")))

    page.extract_text(visitor_text=visit, visitor_operand_before=before)
    return runs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pdf")
    ap.add_argument("--pages", help="the page count you planned: 4, or a range 3-4")
    ap.add_argument("--margin", type=float, default=24, help="the least side margin in points; printers cut inside it")
    ap.add_argument("--min-last-fill", type=float, default=0.25)
    a = ap.parse_args()

    errors, warns, past = [], [], {}
    r = PdfReader(a.pdf)
    n = len(r.pages)
    print("%s: %d page(s)" % (a.pdf, n))

    if a.pages:
        lo, _, hi = a.pages.partition("-")
        lo, hi = int(lo), int(hi or lo)
        if not lo <= n <= hi:
            errors.append("page count is %d, the plan said %s: cut or tighten to the plan, or change the plan on "
                          "purpose" % (n, a.pages))

    info = r.metadata or {}
    if str(info.get("/Title") or "").strip().lower() in DEFAULT_META | {""}:
        errors.append("the file has no title in its properties, so a browser tab and a screen reader show the file "
                      "name: set title= (and author= the brand)")

    seen, bad_fonts = set(), set()
    for page in r.pages:
        for f in fonts_of(page.get("/Resources"), seen):
            b = base_name(f)
            if b.startswith(STANDARD_14) or not embedded(f):
                bad_fonts.add(b)
    if bad_fonts:
        warns.append("%s not embedded: each reader's own stand-in font is used, and a symbol such as ▲ or ✓ prints as "
                     "a box. reportkit embeds its fonts" % ", ".join(sorted(bad_fonts)))

    pages = []
    for i, page in enumerate(r.pages, 1):
        box = page.mediabox
        W, H = float(box.width), float(box.height)
        runs = text_runs(page)
        imgs = image_boxes(page, r)
        pages.append((W, H, runs, imgs))
        missing = Counter()
        for x, y, x_end, size, base, text in runs:
            if x < -0.5 or y < 0 or y > H or x_end > W + 0.5:
                errors.append("page %d: text outside the page at (%.0f, %.0f): %r" % (i, x, y, text[:40]))
            elif x < a.margin - 2 or x_end > W - a.margin + 2:
                past.setdefault(i, []).append(text[:40])
            if 0 < size < 7.95:
                errors.append("page %d: text at %.1f pt (8 pt is the floor): %r" % (i, size, text[:40]))
            info_f = FontInfo.get(base)
            for ch in set(text):
                # reportlab 3.6 keeps the character, later versions write it as U+0000: both print as a box
                if ch in ("\x00", "\ufffd") or (info_f and ch.strip() and ord(ch) not in info_f[0]):
                    missing[(ch, base, text[:40])] += 1
        for (ch, base, text), _ in missing.items():
            shown = "a character" if ch in ("\x00", "\ufffd") else repr(ch)
            errors.append("page %d: %s in %r has no glyph in %s and prints as a box: set symbols such as ▲ ▼ ✓ "
                          "with r.glyph()" % (i, shown, text.replace("\x00", "?"), base))

    # page fill: furniture is text at the same height on most pages near the top or bottom edge (header, footer)
    ys = Counter()
    for W, H, runs, _ in pages:
        for y in {round(rn[1]) for rn in runs if rn[1] > H - 90 or rn[1] < 90}:
            ys[y] += 1
    furniture = {y for y, c in ys.items() if n >= 2 and c >= max(2, (n - 1) * 0.6)}
    extents = []
    for W, H, runs, imgs in pages:
        tops = [rn[1] + rn[3] * 0.8 for rn in runs if round(rn[1]) not in furniture]
        bots = [rn[1] - rn[3] * 0.25 for rn in runs if round(rn[1]) not in furniture]
        tops += [b[3] for b in imgs if b[3] - b[1] < H * 0.9]
        bots += [b[1] for b in imgs if b[3] - b[1] < H * 0.9]
        has_furniture = any(round(rn[1]) in furniture for rn in runs)
        extents.append((max(tops) if tops else None, min(bots) if bots else None, has_furniture))
    # a heading (13.5 pt or larger) with nothing under it on a page that isn't the last: it got split from its block
    for i, (W, H, runs, imgs) in enumerate(pages[:-1], 1):
        content = [rn for rn in runs if round(rn[1]) not in furniture]
        if not content:
            continue
        low = min(content, key=lambda rn: rn[1])
        if low[3] >= 13.5 and not any(b[1] < low[1] for b in imgs):
            errors.append("page %d ends with a heading and nothing under it: %r. Keep it with its block "
                          "(r.keep(...)) or start the section on a new page" % (i, low[5][:50]))
    body = [e for e in extents if e[2] and e[0] is not None]
    if body:
        # the text area: under the running header and above the footer when there are some, else what the pages use
        H0 = pages[0][1]
        heads = [y for y in furniture if y > H0 / 2]
        feet = [y for y in furniture if y < H0 / 2]
        top = min(heads) - 12 if heads else max(e[0] for e in body)
        bottom = max(feet) + 30 if feet else min(e[1] for e in body)
        fills = []
        for i, (t, b, furn) in enumerate(extents, 1):
            if t is None or not furn:
                fills.append(None)
                continue
            fills.append(max(0.0, min(1.0, (top - b) / (top - bottom))) if top > bottom else 1.0)
        shown = ", ".join("p%d %s" % (i, "cover" if f is None else "%d%%" % round(f * 100)) for i, f in
                          enumerate(fills, 1))
        print("page fill: " + shown)
        last = fills[-1]
        if n > 1 and last is not None and last < a.min_last_fill:
            errors.append("last page is only %d%% full: tighten spacing, move a table up, or end with a fuller "
                          "Next steps block so the report doesn't end on a nearly empty page" % round(last * 100))
        for i, f in enumerate(fills[:-1], 1):
            if f is not None and f < 0.6:
                warns.append("page %d is only %d%% full: a block too big to fit was pushed over; split it or "
                             "move something shorter up" % (i, round(f * 100)))

    # the cover: the first page when it has no running header. Count the height its words and pictures take.
    W, H, runs, imgs = pages[0]
    if n > 1 and extents[0][0] is not None and not extents[0][2] or (n > 2 and sum(len(q[5]) for q in runs) < 200 and not imgs):
        rows = {int(rn[1] // (H / 20)) for rn in runs} | {i for b in imgs for i in range(int(b[1] // (H / 20)), int(b[3] // (H / 20)))}
        gap = max((b - a for a, b in zip(sorted(rows), sorted(rows)[1:])), default=20) / 20
        if gap > 0.4:
            errors.append("the cover has nothing on %d%% of its height: put the answer and its numbers there (cover=dict(..., "
                          "answer=, kpis=)) or drop the cover" % round(gap * 100))
    figures = sum(any(ch.isdigit() for ch in rn[5]) for _, _, rs, _ in pages for rn in rs)
    # only reportkit's own files: its charts are pictures. Another writer may draw a chart as lines and boxes, which can't be told from a table here
    if str(info.get("/Creator") or "") == MADE_BY and figures >= 12 and not any(q[3] for q in pages):
        warns.append("%d numbers and no chart: show the one comparison that matters (r.bar_chart or r.line_chart)" % figures)

    if past:
        n_past = sum(len(v) for v in past.values())
        at = min(past)
        warns.append("%d lines come within %g pt of the paper's edge (page %d: %r): a printer may cut them" % (n_past, a.margin, at, past[at][0]))
    for w in warns:
        print("WARNING: " + w)
    for e in errors:
        print("ERROR: " + e)
    if errors:
        print("%d error(s). Fix them and run this again (two rounds at most, then say what is left)." % len(errors))
        sys.exit(1)
    print("OK: %d page(s), nothing outside the page%s." % (n, "" if bad_fonts else ", fonts embedded"))


if __name__ == "__main__":
    main()
