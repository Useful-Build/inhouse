"""Check a .pptx before you hand it over. Exit 1 when any ERROR is found.

    python3 check_deck.py outputs/deck.pptx --must "cost by studio" --must "plan for spring" [--outline]

Errors, measured at 1920 px wide with the real fonts:
  off-canvas   a shape past the slide's edge
  overflow     text taller than its box, or a word wider than it
  slack        a big number that only just fits: another program's font is a little wider, and it will wrap
  overlap      two text, picture or table boxes on top of each other
  split        a number and its unit on different lines
  drift        a title that moves or changes size between slides
  stretched    a picture pulled out of its proportions
  keynote, outside   a file Keynote refuses; a linked or embedded outside part
Warnings: an empty slide, a title that only just fits, sizes set where PowerPoint may ignore them, a lone last word in a
title, weak contrast, the same layout three times, tiny text, a third font, placeholder text, shrink-to-fit text.

Written by Inhouse. Overlap and overflow limits from genspark-ai/genoffice (Apache 2.0); see NOTICE.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from collections import Counter

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.oxml.ns import qn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import font as _font, font_path as _font_path  # noqa: E402
from palette import contrast  # noqa: E402

PX_W = 1920
SLACK = 0.92        # a display number may use this much of its box. One that used 0.96 here wrapped in LibreOffice
TIGHT = 0.96        # a title of several words wraps about 3% early in LibreOffice; past this it gains a line it has no room for
BIG_PT = 28         # from here up a wrapped line wrecks the slide
FULL = 0.70         # the share of the body a content slide should reach down to, at least
UNIT = re.compile(r"^(%|€|\$|£|k\b|M\b|EUR|pts?\b|pp\b|units?\b|weeks?\b|days?\b|orders?\b|items?\b|x\b)", re.I)
NUM_END = re.compile(r"[\d.,]+$")


class Ctx:
    def __init__(self, prs):
        self.scale = PX_W / prs.slide_width  # px per EMU
        self.w, self.h = PX_W, prs.slide_height * self.scale
        self.missing_fonts: set[str] = set()


def _emu_attr(el, name, default):
    v = el.get(name) if el is not None else None
    return int(v) if v is not None else default


def inherited(shape, prs) -> dict:
    """The font and size a shape's text gets when its runs don't say: its own list style, then the layout's and the
    master's placeholder, the master's text styles, the theme."""
    found = {}

    def take(lst):
        d = lst.find(qn("a:lvl1pPr") + "/" + qn("a:defRPr")) if lst is not None else None
        if d is not None:
            if d.get("sz"):
                found.setdefault("size", int(d.get("sz")) / 100)
            if d.get("b"):
                found.setdefault("bold", d.get("b") == "1")
            f = d.find(qn("a:latin"))
            if f is not None and f.get("typeface"):
                found.setdefault("font", f.get("typeface"))
    take(shape._element.find(".//" + qn("a:lstStyle")))
    kind = "other"
    if shape.is_placeholder:
        ph = shape.placeholder_format
        kind = "title" if "TITLE" in str(ph.type) and "SUB" not in str(ph.type) else "other" if str(ph.type).split(" ")[0] in ("DATE", "FOOTER", "SLIDE_NUMBER") else "body"
        layout = shape.part.slide.slide_layout
        for group, same in ((layout.placeholders, lambda q: q.placeholder_format.idx == ph.idx), (layout.slide_master.placeholders, lambda q: q.placeholder_format.type == ph.type)):
            for q in group:
                if same(q):
                    take(q._element.find(".//" + qn("a:lstStyle")))
    take(prs.slide_master._element.find(qn("p:txStyles") + "/" + qn(f"p:{kind}Style")))
    face = found.get("font", "+mn-lt")
    if face.startswith("+"):
        theme = next((r.target_part.blob for r in prs.slide_master.part.rels.values() if r.reltype.endswith("/theme")), b"").decode("utf-8", "replace")
        m = re.search(rf"<a:{'major' if 'mj' in face else 'minor'}Font>\s*<a:latin typeface=\"([^\"]+)", theme)
        face = m.group(1) if m else "Calibri"
    return {"font": face, "size": found.get("size", 18.0), "bold": found.get("bold", False)}


def title_of(slide, sized):
    """The slide's title: its title placeholder, else the biggest text that starts in the top fifth. sized: [(pt, shape)]."""
    t = slide.shapes.title
    if t is not None and t.has_text_frame and t.text_frame.text.strip():
        return next(((z, s) for z, s in sized if s.shape_id == t.shape_id), None)
    return max(sized, key=lambda e: e[0], default=None)


def _runs(p, defaults):
    """(text, family, bold, size_pt) for each run of paragraph p. A run that doesn't say takes the paragraph's own
    default (what paragraph.font writes), as LibreOffice and Inhouse's preview do, then the inherited one."""
    d = p._p.find(qn("a:pPr") + "/" + qn("a:defRPr"))
    if d is not None:
        latin = d.find(qn("a:latin"))
        defaults = {"font": latin.get("typeface") if latin is not None and latin.get("typeface") else defaults["font"],
                    "size": int(d.get("sz")) / 100 if d.get("sz") else defaults["size"],
                    "bold": d.get("b") == "1" if d.get("b") else defaults.get("bold", False)}
    out = []
    for r in p.runs:
        f = r.font
        out.append((r.text, f.name or defaults["font"], defaults.get("bold", False) if f.bold is None else f.bold, f.size.pt if f.size else defaults["size"]))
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
    grows, shrinks = bp.find(qn("a:spAutoFit")) is not None, bp.find(qn("a:normAutofit")) is not None
    if need > inner_h + 4 and not grows:     # a box set to grow with its text can't overflow; what it then covers is caught as an overlap
        problems.append(("autofit" if shrinks else "overflow", f"text needs {need / 144:.2f} in, box has {inner_h / 144:.2f} in"))
    elif max((sz for p in tf.paragraphs for *_, sz in _runs(p, defaults)), default=0) >= BIG_PT:
        wraps = bp.get("wrap") != "none"
        one = len(tf.text.split()) == 1
        tight, _, _, tight_lines = measure(tf, inner_w * (SLACK if one else TIGHT), ctx, defaults)
        if (one and widest > inner_w * SLACK) or (wraps and tight > inner_h + 4):
            problems.append(("slack" if one else "tight", f"fits with under {1 - (SLACK if one else TIGHT):.0%} to spare and may wrap in another program: make the box wider or the type smaller"))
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
    # a table that grows past its frame is only a fault when it then covers something or leaves the slide: the box
    # returned here carries the grown height into those two checks
    return (x, y, x + shape.width * ctx.scale, y + total), problems


def _walk(shapes):
    for sh in shapes:
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from _walk(sh.shapes)
        else:
            yield sh


def _solid(sh):
    """The shape's own flat fill as #RRGGBB, or None."""
    el = sh._element.find(".//" + qn("p:spPr"))
    c = el.find(qn("a:solidFill") + "/" + qn("a:srgbClr")) if el is not None else None
    return "#" + c.get("val") if c is not None else None


def _ground(slide):
    """The slide's background as #RRGGBB; None when it's a theme colour or a picture we can't read."""
    f = slide.background.fill
    if f.type is None:
        return "#FFFFFF"
    return f"#{f.fore_color.rgb}" if str(f.type).startswith("SOLID") and str(f.fore_color.type).startswith("RGB") else None


def _label(sh):
    if sh.has_text_frame and sh.text_frame.text.strip():
        return '"' + re.sub(r"\s+", " ", sh.text_frame.text.strip())[:48] + '"'
    return f"{sh.shape_type and sh.shape_type.name.lower() or 'shape'} {sh.name!r}"


def check(path):
    prs = Presentation(path)
    ctx = Ctx(prs)
    errors, warns, loose = [], [], []
    # file-level: Keynote's notes-master list, outside parts
    pel = prs.part._element
    if any(rel.reltype.endswith("/notesMaster") for rel in prs.part.rels.values()) and pel.find(qn("p:notesMasterIdLst")) is None:
        errors.append("deck: ERROR keynote: speaker notes without a notes-master entry in presentation.xml, which Keynote refuses. Save through deckkit's Deck.save, or run deckkit.keynote_safe(path)")
    for part in prs.part.package.iter_parts():
        pn = str(part.partname)
        if re.search(r"(oleObject|embeddings/|vbaProject|/media/.*\.(mp4|mov|wav|mp3|m4a))", pn, re.I):
            errors.append(f"deck: ERROR outside: embedded part {pn}")
        for rel in part.rels.values():
            if rel.is_external and not rel.reltype.endswith("/hyperlink"):
                errors.append(f"deck: ERROR outside: linked {rel.reltype.rsplit('/', 1)[-1]} {rel.target_ref}")
    families: set[str] = set()
    titles, shapes_of = [], []
    count = len(prs.slides)
    grounds = Counter(g for g in map(_ground, prs.slides) if g)
    page = grounds.most_common(1)[0][0] if grounds else "#FFFFFF"      # the deck's own page colour, whatever it is
    if not count:
        errors.append("deck: ERROR no slides")
    for n, slide in enumerate(prs.slides, 1):
        boxes, ground, panels, reach = [], _ground(slide), [], []
        for sh in _walk(slide.shapes):
            x0, y0 = sh.left * ctx.scale, sh.top * ctx.scale
            x1, y1 = x0 + sh.width * ctx.scale, y0 + sh.height * ctx.scale
            probs, box = [], None
            defaults = inherited(sh, prs) if sh.has_text_frame else {"font": "Calibri", "size": 18.0}
            if sh.has_text_frame and sh.text_frame.text.strip():
                box, probs = text_box(sh, ctx, defaults)
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        families.add((r.font.name or defaults["font"]).lower())
                        if r.font.size and r.font.size.pt < 10:
                            warns.append(f"slide {n}: WARN {r.font.size.pt:g} pt text in {_label(sh)}: 10 pt is the floor")
                if re.search(r"click to (add|edit)|lorem ipsum|\bTODO\b|\[(insert|placeholder)", sh.text_frame.text, re.I):
                    warns.append(f"slide {n}: WARN placeholder text in {_label(sh)}")
            elif getattr(sh, "has_table", False):
                box, probs = table_box(sh, ctx, defaults)
                y1 = max(y1, box[3])
            elif sh.shape_type == MSO_SHAPE_TYPE.PICTURE:
                box = (x0, y0, x1, y1)
            for k, m in probs:
                if k == "autofit":
                    warns.append(f"slide {n}: WARN overflow: {_label(sh)}: {m}. PowerPoint will shrink the type to fit; cut words instead")
                elif k == "tight":
                    warns.append(f"slide {n}: WARN {k}: {_label(sh)}: {m}")
                else:
                    errors.append(f"slide {n}: ERROR {k}: {_label(sh)}: {m}")
            if sh.has_text_frame and any(p._p.find(qn("a:pPr") + "/" + qn("a:defRPr")) is not None and any(r.text.strip() and r.font.size is None for r in p.runs) for p in sh.text_frame.paragraphs):
                loose.append((n, _label(sh)))
            fill = _solid(sh)
            if fill and not (sh.has_text_frame and sh.text_frame.text.strip()):
                panels.append(((x0, y0, x1, y1), fill))
            if sh.shape_type == MSO_SHAPE_TYPE.PICTURE and sh.height:
                iw, ih = sh.image.size
                iw, ih = iw * (1 - sh.crop_left - sh.crop_right), ih * (1 - sh.crop_top - sh.crop_bottom)
                if abs((iw / ih) / (sh.width / sh.height) - 1) > 0.03:
                    errors.append(f"slide {n}: ERROR stretched: {_label(sh)} is {iw / ih:.2f}:1 but drawn {sh.width / sh.height:.2f}:1")
            if box and sh.has_text_frame:
                under = fill or next((c for b, c in reversed(panels) if b[0] - 4 <= box[0] and b[1] - 4 <= box[1] and b[2] + 4 >= box[2] and b[3] + 4 >= box[3]), ground)
                for p in sh.text_frame.paragraphs:
                    for r in p.runs:
                        c = r.font.color
                        if under and r.text.strip() and c is not None and c.type is not None and str(c.type).startswith("RGB"):
                            got, need = contrast(str(c.rgb), under), 3 if (r.font.size and r.font.size.pt >= 24) else 4.5
                            if got < need - 0.05:
                                warns.append(f'slide {n}: WARN contrast: "{r.text.strip()[:30]}" is {got:.1f}:1 on its ground, needs {need}:1')
            if box and box[1] < ctx.h * 0.9:
                reach.append(box)
            # text is judged by where its ink falls: an empty part of its frame past the edge harms nothing
            for bx0, by0, bx1, by1 in [box] if box and sh.has_text_frame else [(x0, y0, x1, y1)] + ([box] if box else []):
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
        # the title: the biggest text that starts in the top fifth
        head = [(max((z for p in s.text_frame.paragraphs for *_, z in _runs(p, inherited(s, prs))), default=0), s) for b, s in boxes if s.has_text_frame and s.top * ctx.scale < ctx.h * 0.2]
        head = title_of(slide, head)
        field = ground is not None and contrast(ground, page) > 1.3
        plain = 1 < n < count and not field
        if head and plain:
            size, t = head
            if t.name != "Claim":  # the kit's verdict layout places its claim apart from the page titles
                titles.append((n, round(t.left * ctx.scale), round(t.top * ctx.scale), size))
            *_, text_lines = measure(t.text_frame, t.width * ctx.scale * 0.97, ctx, inherited(t, prs))  # LibreOffice wraps about 3% early
            if len(text_lines) > 1 and len(text_lines[-1].split()) == 1:
                warns.append(f'slide {n}: WARN lone word: the title ends on "{text_lines[-1]}" alone: narrow its box or cut a word')
            if len(text_lines) > 2:
                warns.append(f"slide {n}: WARN the title takes {len(text_lines)} lines: two at most")
        words = sum(len(sh.text_frame.text.split()) for sh in slide.shapes if sh.has_text_frame)
        if words > 150:
            warns.append(f"slide {n}: WARN {words} words: too many even for a deck that's read alone. Cut or split it")
        if plain and reach:
            top, foot = ctx.h * 0.24, ctx.h * 0.88
            low = max(b[3] for b in reach)
            if (low - top) / (foot - top) < FULL:
                warns.append(f"slide {n}: WARN empty: nothing below {low / ctx.h:.0%} of the slide. Use a bigger chart, larger type or another layout; don't add filler")
            right = max(b[2] for b in reach if b[1] > ctx.h * 0.2) if any(b[1] > ctx.h * 0.2 for b in reach) else ctx.w
            if right < ctx.w * 0.6:
                warns.append(f"slide {n}: WARN empty: the right {1 - right / ctx.w:.0%} of the slide holds nothing")
        shapes_of.append((n, plain, tuple(sorted((s.shape_type and s.shape_type.name, round(b[0] / 160), round(b[1] / 160)) for b, s in boxes if b[1] < ctx.h * 0.9))))
    if titles:
        usual = Counter(t[1:3] for t in titles).most_common(1)[0][0]
        size = Counter(t[3] for t in titles).most_common(1)[0][0]
        for n, x, y, z in titles:
            if abs(x - usual[0]) > 8 or abs(y - usual[1]) > 8 or abs(z - size) > 1:
                errors.append(f"slide {n}: ERROR drift: the title sits at {x},{y} px in {z:g} pt; the others at {usual[0]},{usual[1]} in {size:g} pt")
    for (a, pa, x), (_, pb, y), (c, pc, z) in zip(shapes_of, shapes_of[1:], shapes_of[2:]):
        if pa and pb and pc and x == y == z:
            warns.append(f"slides {a} to {c}: WARN the same layout three times: change the middle one")
    fams = families - {"arial"}  # Arial carries only the bullet glyph
    if len(fams) > 2:
        warns.append(f"deck: WARN {len(fams)} font families ({', '.join(sorted(fams))}): keep one title and one body font")
    if ctx.missing_fonts:
        warns.append(f"deck: WARN measured with DejaVu Sans in place of {', '.join(sorted(ctx.missing_fonts))} (not installed)")
    if loose:
        warns.append(f"deck: WARN {len(loose)} boxes styled through paragraph.font (slide {loose[0][0]}: {loose[0][1]}): LibreOffice follows it, PowerPoint may fall back to "
                     "its default size. Set the font on each run")
    return prs, errors, warns


def slide_texts(prs):
    out = []
    for slide in prs.slides:
        parts = []
        for sh in _walk(slide.shapes):
            if sh.has_text_frame and sh.text_frame.text.strip():
                parts.append(sh.text_frame.text.strip())
            elif getattr(sh, "has_table", False):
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
        print(f"{status:9} {item}" + (f" (slide {where})" if where and status != "MISSING" else "") + (": the words differ, so look: is it really answered there?" if status == "MENTIONED" else ""))
        missing += status == "MISSING"     # MENTIONED is a word match only: an ask covered in other words must not fail the deck
    print(f"{len(prs.slides)} slides: {len(errors)} errors, {len(warns)} warnings" + (f", {missing} asks missing" if a.must else ""))
    sys.exit(1 if errors or missing else 0)


if __name__ == "__main__":
    main()
