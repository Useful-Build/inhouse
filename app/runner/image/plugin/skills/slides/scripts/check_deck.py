"""Check a .pptx before you hand it over. Exit 1 when any ERROR is found.

    python3 check_deck.py outputs/deck.pptx                      # layout check
    python3 check_deck.py outputs/deck.pptx --outline            # every slide's text, in order
    python3 check_deck.py outputs/deck.pptx --must "margin per piece" --must "minimum order"

Errors (measured at 1920 px wide, text with the real font found through matplotlib):
  off-canvas   a shape past the slide edge by more than 8 px
  overflow     text taller than its box by more than 4 px, or one word wider than its box
  overlap      two text, picture or table boxes sharing >= 12% of the smaller one and >= 400 px²
  split        a number and its unit (or currency sign) broken across two lines
  keynote      a notes master that presentation.xml doesn't list (Keynote refuses the file)
  outside      a linked or embedded outside part (external link, OLE object, macro, media)
Warnings: text under 10 pt, more than two font families, leftover placeholder text.

Written by Inhouse. Thresholds from genspark-ai/genoffice layout-audit (Apache 2.0); see NOTICE.
"""
from __future__ import annotations

import argparse
import re
import sys
from functools import lru_cache

from PIL import ImageFont
from matplotlib import font_manager
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.oxml.ns import qn

PX_W = 1920
FONT_FILES = {  # the stand-ins the runner has for Office fonts, all metric-compatible
    "calibri": "Carlito", "carlito": "Carlito", "cambria": "Caladea", "caladea": "Caladea",
    "arial": "Liberation Sans", "helvetica": "Liberation Sans", "liberation sans": "Liberation Sans",
    "times new roman": "Liberation Serif", "courier new": "Liberation Mono",
}
UNIT = re.compile(r"^(%|€|\$|£|k\b|M\b|EUR|pts?\b|pp\b|units?\b|weeks?\b|days?\b|orders?\b|items?\b|x\b)", re.I)
NUM_END = re.compile(r"[\d.,]+$")


class Ctx:
    def __init__(self, prs):
        self.scale = PX_W / prs.slide_width  # px per EMU
        self.w, self.h = PX_W, prs.slide_height * self.scale
        self.missing_fonts: set[str] = set()


@lru_cache(maxsize=None)
def _font_path(family: str, bold: bool) -> str | None:
    name = FONT_FILES.get(family.lower(), family)
    try:
        return font_manager.findfont(font_manager.FontProperties(family=name, weight="bold" if bold else "normal"),
                                     fallback_to_default=False)
    except ValueError:
        return None


@lru_cache(maxsize=None)
def _font(family: str, bold: bool, px: int):
    path = _font_path(family, bold) or _font_path("DejaVu Sans", bold)
    return ImageFont.truetype(path, px)


def _emu_attr(el, name, default):
    v = el.get(name) if el is not None else None
    return int(v) if v is not None else default


def _runs(p, defaults):
    """(text, family, bold, size_pt) for each run of paragraph p."""
    out = []
    for r in p.runs:
        f = r.font
        out.append((r.text, f.name or defaults["font"], bool(f.bold), f.size.pt if f.size else defaults["size"]))
    return out


def _para_spacing(p):
    pPr = p._p.pPr
    mult, before, after, marl = 1.0, 0.0, 0.0, 0
    if pPr is not None:
        ls = pPr.find(qn("a:lnSpc"))
        if ls is not None:
            pct, pts = ls.find(qn("a:spcPct")), ls.find(qn("a:spcPts"))
            if pct is not None:
                mult = int(pct.get("val")) / 100000
            elif pts is not None:
                mult = -int(pts.get("val")) / 100  # negative: absolute points
        for tag, key in (("a:spcBef", "b"), ("a:spcAft", "a")):
            el = pPr.find(qn(tag))
            pts = el.find(qn("a:spcPts")) if el is not None else None
            if pts is not None:
                if key == "b":
                    before = int(pts.get("val")) / 100
                else:
                    after = int(pts.get("val")) / 100
        marl = int(pPr.get("marL", 0))
    return mult, before, after, marl


def measure(tf, width_px, ctx, defaults):
    """Lay out a text frame like PowerPoint does. Returns (height_px, widest_line_px, problems, line_texts)."""
    pt = ctx.scale * 12700
    wrap = tf._txBody.bodyPr.get("wrap") != "none"
    total, widest, problems, lines_out = 0.0, 0.0, [], []
    paras = tf.paragraphs
    for i, p in enumerate(paras):
        mult, before, after, marl = _para_spacing(p)
        avail = width_px - marl * ctx.scale
        runs = _runs(p, defaults) or [("", defaults["font"], False, defaults["size"])]
        # words keep their font; break only at normal spaces (never at a non-breaking space)
        words = []
        for text, fam, bold, size in runs:
            if _font_path(fam, bold) is None:
                ctx.missing_fonts.add(fam)
            font = _font(fam, bold, max(1, round(size * pt)))
            for tok in re.split(r"( )", text):
                if tok == "":
                    continue
                words.append((tok, font, size))
        line_sizes, lines, cur, cur_w = [], [], [], 0.0
        for tok, font, size in words:
            w = font.getlength(tok)
            if tok == " ":
                cur.append((tok, w, size))
                cur_w += w
                continue
            if wrap and cur and cur_w + w > avail + 0.5:
                while cur and cur[-1][0] == " ":
                    cur_w -= cur.pop()[1]
                lines.append(cur)
                cur, cur_w = [], 0.0
            if w > avail + 2:
                problems.append(("overflow", f'the word "{tok}" is wider than its box'))
            cur.append((tok, w, size))
            cur_w += w
        lines.append(cur)
        for a, b in zip(lines, lines[1:]):  # number split from unit at a line break
            last = next((t for t, _, _ in reversed(a) if t != " "), "")
            first = next((t for t, _, _ in b if t != " "), "")
            if (NUM_END.search(last) and UNIT.match(first)) or last in ("€", "$", "£"):
                problems.append(("split", f'"{last}" and "{first}" fall on different lines'))
        for ln in lines:
            txt = "".join(t for t, _, _ in ln).strip()
            lines_out.append(txt)
            widest = max(widest, sum(w for _, w, _ in ln))
            size = max([s for _, _, s in ln] or [runs[0][3]])
            fam, bold = runs[0][1], runs[0][2]
            asc, desc = _font(fam, bold, max(1, round(size * pt))).getmetrics()
            total += (-mult * pt) if mult < 0 else (asc + desc) * mult
        total += (before * pt if i > 0 else 0) + (after * pt if i < len(paras) - 1 else 0)
    return total, widest, problems, lines_out


def text_box(shape, ctx, defaults):
    """Measured ink box of a text shape, plus problems."""
    tf = shape.text_frame
    bp = tf._txBody.bodyPr
    l, r = _emu_attr(bp, "lIns", 91440), _emu_attr(bp, "rIns", 91440)
    t, b = _emu_attr(bp, "tIns", 45720), _emu_attr(bp, "bIns", 45720)
    x, y = shape.left * ctx.scale, shape.top * ctx.scale
    w, h = shape.width * ctx.scale, shape.height * ctx.scale
    inner_w, inner_h = w - (l + r) * ctx.scale, h - (t + b) * ctx.scale
    need, widest, problems, _ = measure(tf, inner_w, ctx, defaults)
    autofit = bp.find(qn("a:spAutoFit")) is not None or bp.find(qn("a:normAutofit")) is not None
    if need > inner_h + 4 and not autofit:
        problems.append(("overflow", f"text needs {need / 144:.2f} in, box has {inner_h / 144:.2f} in"))
    anchor = bp.get("anchor", "t")
    top = y + t * ctx.scale
    if anchor == "ctr":
        top = y + h / 2 - need / 2
    elif anchor == "b":
        top = y + h - b * ctx.scale - need
    algn = tf.paragraphs[0].alignment
    left = x + l * ctx.scale
    a = str(algn) if algn is not None else ""
    if "RIGHT" in a:
        left = x + w - r * ctx.scale - widest
    elif "CENTER" in a:
        left = x + w / 2 - widest / 2
    return (left, top, left + widest, top + need), problems


def table_box(shape, ctx, defaults):
    tbl = shape.table
    problems, total = [], 0.0
    for row in tbl.rows:
        need_row = row.height * ctx.scale
        for ci, cell in enumerate(row.cells):
            tcPr = cell._tc.tcPr
            ml, mr = _emu_attr(tcPr, "marL", 91440), _emu_attr(tcPr, "marR", 91440)
            mt, mb = _emu_attr(tcPr, "marT", 45720), _emu_attr(tcPr, "marB", 45720)
            cw = tbl.columns[ci].width * ctx.scale - (ml + mr) * ctx.scale
            need, _, probs, _ = measure(cell.text_frame, cw, ctx, defaults)
            problems += [(k, f"table cell: {m}") for k, m in probs]
            need_row = max(need_row, need + (mt + mb) * ctx.scale)
        total += need_row
    x, y = shape.left * ctx.scale, shape.top * ctx.scale
    if total > shape.height * ctx.scale + 4:
        problems.append(("overflow", f"rows grow the table to {total / 144:.2f} in, frame says {shape.height * ctx.scale / 144:.2f} in"))
    return (x, y, x + shape.width * ctx.scale, y + total), problems


def _walk(shapes):
    for sh in shapes:
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from _walk(sh.shapes)
        else:
            yield sh


def _label(sh):
    if sh.has_text_frame and sh.text_frame.text.strip():
        return '"' + re.sub(r"\s+", " ", sh.text_frame.text.strip())[:48] + '"'
    return f"{sh.shape_type and sh.shape_type.name.lower() or 'shape'} {sh.name!r}"


def check(path):
    prs = Presentation(path)
    ctx = Ctx(prs)
    defaults = {"font": "Calibri", "size": 18.0}
    errors, warns = [], []
    # file-level: Keynote's notes-master list, outside parts
    pel = prs.part._element
    if any(rel.reltype.endswith("/notesMaster") for rel in prs.part.rels.values()) and pel.find(qn("p:notesMasterIdLst")) is None:
        errors.append("deck: ERROR keynote: notes master not listed in presentation.xml; save through deck.py's Deck.save")
    for part in prs.part.package.iter_parts():
        pn = str(part.partname)
        if re.search(r"(oleObject|embeddings/|vbaProject|/media/.*\.(mp4|mov|wav|mp3|m4a))", pn, re.I):
            errors.append(f"deck: ERROR outside: embedded part {pn}")
        for rel in part.rels.values():
            if rel.is_external and not rel.reltype.endswith("/hyperlink"):
                errors.append(f"deck: ERROR outside: linked {rel.reltype.rsplit('/', 1)[-1]} {rel.target_ref}")
    families: set[str] = set()
    for n, slide in enumerate(prs.slides, 1):
        boxes = []
        for sh in _walk(slide.shapes):
            x0, y0 = sh.left * ctx.scale, sh.top * ctx.scale
            x1, y1 = x0 + sh.width * ctx.scale, y0 + sh.height * ctx.scale
            probs, box = [], None
            if sh.has_text_frame and sh.text_frame.text.strip():
                box, probs = text_box(sh, ctx, defaults)
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        families.add((r.font.name or "Calibri").lower())
                        if r.font.size and r.font.size.pt < 10:
                            warns.append(f"slide {n}: WARN {r.font.size.pt:g} pt text in {_label(sh)}: 10 pt is the floor")
                if re.search(r"click to (add|edit)|lorem ipsum|\bTODO\b|\[(insert|placeholder)", sh.text_frame.text, re.I):
                    warns.append(f"slide {n}: WARN placeholder text in {_label(sh)}")
            elif getattr(sh, "has_table", False) and sh.has_table:
                box, probs = table_box(sh, ctx, defaults)
                y1 = max(y1, box[3])
            elif sh.shape_type == MSO_SHAPE_TYPE.PICTURE:
                box = (x0, y0, x1, y1)
            for k, m in probs:
                errors.append(f"slide {n}: ERROR {k}: {_label(sh)}: {m}")
            ex = [box] if box else []
            for bx0, by0, bx1, by1 in [(x0, y0, x1, y1)] + ex:
                if bx0 < -8 or by0 < -8 or bx1 > ctx.w + 8 or by1 > ctx.h + 8:
                    errors.append(f"slide {n}: ERROR off-canvas: {_label(sh)} reaches past the slide edge")
                    break
            if box and (box[2] - box[0]) * (box[3] - box[1]) < 0.7 * ctx.w * ctx.h:
                boxes.append((box, sh))
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                (a, sa), (b, sb) = boxes[i], boxes[j]
                iw, ih = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
                if iw <= 0 or ih <= 0:
                    continue
                inter = iw * ih
                small = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])) or 1
                if inter >= 0.12 * small and inter >= 400:
                    errors.append(f"slide {n}: ERROR overlap: {_label(sa)} and {_label(sb)} share {inter / small:.0%} of the smaller box")
    fams = families - {"arial"}  # Arial carries only the bullet glyph
    if len(fams) > 2:
        warns.append(f"deck: WARN {len(fams)} font families ({', '.join(sorted(fams))}): keep one title and one body font")
    if ctx.missing_fonts:
        warns.append(f"deck: WARN measured with DejaVu Sans in place of {', '.join(sorted(ctx.missing_fonts))} (not installed)")
    return prs, errors, warns


def slide_texts(prs):
    out = []
    for slide in prs.slides:
        parts = []
        for sh in _walk(slide.shapes):
            if sh.has_text_frame and sh.text_frame.text.strip():
                parts.append(sh.text_frame.text.strip())
            elif getattr(sh, "has_table", False) and sh.has_table:
                parts += [" | ".join(c.text for c in row.cells) for row in sh.table.rows]
        notes = slide.notes_slide.notes_text_frame.text.strip() if slide.has_notes_slide else ""
        out.append(("\n".join(parts), notes))
    return out


def _stems(s):
    return {w[:5] for w in re.findall(r"[a-z0-9€%]+", s.lower().replace("\u00a0", " ")) if len(w) >= 3 or w.isdigit()}


def must_include(prs, items):
    texts = slide_texts(prs)
    rows = []
    for item in items:
        want = _stems(item)
        best, where = 0.0, None
        for n, (body, notes) in enumerate(texts, 1):
            got = len(want & _stems(body)) / (len(want) or 1)
            if got > best:
                best, where = got, n
        in_notes = any(want <= _stems(nt) for _, nt in texts)
        status = "COVERED" if best == 1 else "MENTIONED" if best >= 0.5 or in_notes else "MISSING"
        rows.append((status, item, where))
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("deck")
    ap.add_argument("--outline", action="store_true", help="print each slide's text and notes")
    ap.add_argument("--must", action="append", default=[], help="an item the person asked for (repeat)")
    a = ap.parse_args()
    prs, errors, warns = check(a.deck)
    if a.outline:
        for n, (body, notes) in enumerate(slide_texts(prs), 1):
            print(f"--- slide {n} ---\n{body}" + (f"\n[notes] {notes}" if notes else ""))
    for line in errors + warns:
        print(line)
    missing = 0
    for status, item, where in must_include(prs, a.must):
        print(f"{status:9} {item}" + (f" (slide {where})" if where and status != "MISSING" else ""))
        missing += status != "COVERED"
    print(f"{len(prs.slides)} slides: {len(errors)} errors, {len(warns)} warnings" + (f", {missing} asks not covered" if a.must else ""))
    sys.exit(1 if errors or missing else 0)


if __name__ == "__main__":
    main()
