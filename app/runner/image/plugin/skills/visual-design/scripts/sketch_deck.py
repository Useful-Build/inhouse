"""Draws a deck with Pillow: one image per slide on a contact sheet. Used by preview.py.

It paints what deckkit writes (text boxes, tables, pictures, rectangles, ovals, triangles, lines) with the same fonts
the checker measures with. Theme colours, charts and effects from other people's decks are left out: use --office there.
"""
from __future__ import annotations

import io
import os
import sys

from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE as T
from pptx.oxml.ns import qn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from check_deck import _emu_attr, _ground, _para_spacing, _runs, _solid, _walk  # noqa: E402
from measure import font  # noqa: E402

DEF = {"font": "Calibri", "size": 18.0}


def _color(run):
    c = run.font.color
    return f"#{c.rgb}" if c is not None and c.type is not None and str(c.type).startswith("RGB") else "#000000"


def _text(d, tf, x, y, w, h, k, anchor):
    """Lay out and paint a text frame. k: px per EMU."""
    pt, wrap, rows, total = k * 12700, tf._txBody.bodyPr.get("wrap") != "none", [], 0.0
    for i, p in enumerate(tf.paragraphs):
        mult, before, after, marl = _para_spacing(p)
        ind, words = marl * k, []
        for run, (t, fam, bold, size) in zip(p.runs, _runs(p, DEF)):
            f = font(fam, bold, max(1, round(size * pt)))
            for part in t.replace("\u00a0", "\x01").split(" "):
                words += [(part.replace("\x01", "\u00a0"), f, _color(run)), (" ", f, None)]
            words = words[:-1]
        line, used, lines = [], 0.0, []
        for t, f, c in words:
            tw = f.getlength(t)
            if wrap and line and t != " " and used + tw > w - ind:
                lines.append(line)
                line, used = [], 0.0
            if line or t != " ":
                line.append((used, t, f, c, tw))
                used += tw
        lines.append(line)
        total += before * pt if i else 0
        for j, ln in enumerate(lines):
            f0 = max((q[2] for q in ln), key=lambda q: q.size, default=font("Calibri", False, max(1, round(18 * pt))))
            high = sum(f0.getmetrics()) * (mult if mult > 0 else 1)
            rows.append((total, ln, ind, bool(marl) and j == 0, str(p.alignment), f0.getmetrics()[0], high))
            total += high
        total += after * pt if i < len(tf.paragraphs) - 1 else 0
    top = y + {"ctr": (h - total) / 2, "b": h - total}.get(anchor, 0)
    for dy, ln, ind, dot, al, asc, high in rows:
        used = ln[-1][0] + ln[-1][4] if ln else 0
        dx = ind if "RIGHT" not in al and "CENTER" not in al else (w - used) / (1 if "RIGHT" in al else 2)
        if dot and ln:
            d.text((x, top + dy + asc), "•", font=ln[0][2], fill="#888888", anchor="ls")
        for off, t, f, c, _ in ln:
            if c:
                d.text((x + dx + off, top + dy + asc), t, font=f, fill=c, anchor="ls")


def slide_image(slide, sw, sh, px=960):
    k = px * 2 / sw
    im = Image.new("RGB", (px * 2, round(sh * k)), _ground(slide) or "#FFFFFF")
    d = ImageDraw.Draw(im)
    for s in _walk(slide.shapes):
        if s.width is None:
            continue
        x, y, w, h = (v * k for v in (s.left, s.top, s.width, s.height))
        if s.shape_type == T.PICTURE:
            im.paste(Image.open(io.BytesIO(s.image.blob)).convert("RGB").resize((max(1, round(w)), max(1, round(h)))), (round(x), round(y)))
        elif getattr(s, "has_table", False):
            yy = y
            for row in s.table.rows:
                xx, rh = x, row.height * k
                for i, c in enumerate(row.cells):
                    cw, pr = s.table.columns[i].width * k, c._tc.tcPr
                    ml, mr = _emu_attr(pr, "marL", 91440) * k, _emu_attr(pr, "marR", 91440) * k
                    _text(d, c.text_frame, xx + ml, yy, cw - ml - mr, rh, k, pr.get("anchor", "t") if pr is not None else "t")
                    for tag, ly in (("a:lnT", yy), ("a:lnB", yy + rh)):
                        ln = pr.find(qn(tag)) if pr is not None else None
                        col = ln.find(".//" + qn("a:srgbClr")) if ln is not None else None
                        if col is not None:
                            d.line((xx, ly, xx + cw, ly), fill="#" + col.get("val"), width=max(1, round(int(ln.get("w", 9525)) * k)))
                    xx += cw
                yy += rh
        elif s.shape_type is None or s.shape_type == T.LINE or s._element.tag == qn("p:cxnSp"):
            col = s._element.find(".//" + qn("a:ln") + "//" + qn("a:srgbClr"))
            if col is not None:
                d.line((x, y, x + w, y + h), fill="#" + col.get("val"), width=max(1, round(s.line.width * k)))
        else:
            fill = _solid(s)
            if fill:
                kind = str(s.auto_shape_type) if s.shape_type == T.AUTO_SHAPE else ""
                if "OVAL" in kind:
                    d.ellipse((x, y, x + w, y + h), fill=fill)
                elif "TRIANGLE" in kind:
                    down = round(s.rotation) == 180
                    d.polygon([(x, y), (x + w, y), (x + w / 2, y + h)] if down else [(x, y + h), (x + w, y + h), (x + w / 2, y)], fill=fill)
                else:
                    d.rectangle((x, y, x + w, y + h), fill=fill)
            if s.has_text_frame and s.text_frame.text.strip():
                bp = s.text_frame._txBody.bodyPr
                l, r, t, b = (_emu_attr(bp, a, v) * k for a, v in (("lIns", 91440), ("rIns", 91440), ("tIns", 45720), ("bIns", 45720)))
                _text(d, s.text_frame, x + l, y + t, w - l - r, h - t - b, k, bp.get("anchor", "t"))
    return im.resize((px, round(sh * k / 2)), Image.LANCZOS)


def sheet(path: str, cols: int = 2, px: int = 800) -> Image.Image:
    prs = Presentation(path)
    ims = [slide_image(s, prs.slide_width, prs.slide_height, px) for s in prs.slides]
    w, h, rows = px + 16, ims[0].height + 16, -(-len(ims) // cols)
    out = Image.new("RGB", (cols * w + 16, rows * h + 16), "#9A9A9A")
    for i, im in enumerate(ims):
        out.paste(im, (16 + i % cols * w, 16 + i // cols * h))
    return out
