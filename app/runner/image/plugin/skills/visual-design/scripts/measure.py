"""Text widths from the real font files, for layout and for the checks. Needs Pillow and matplotlib, nothing else.

The runner has same-width stand-ins for the Office fonts (Carlito for Calibri, Caladea for Cambria, Liberation for
Arial, Times and Courier), so a width measured here is the width in PowerPoint. A web page uses the reader's own
system font instead: `px()` adds 8% for that.
"""
from __future__ import annotations

from functools import lru_cache

STAND_INS = {"calibri": "Carlito", "carlito": "Carlito", "cambria": "Caladea", "caladea": "Caladea",
             "arial": "Liberation Sans", "helvetica": "Liberation Sans", "liberation sans": "Liberation Sans",
             "times new roman": "Liberation Serif", "liberation serif": "Liberation Serif",
             "courier new": "Liberation Mono", "liberation mono": "Liberation Mono"}


@lru_cache(maxsize=None)
def font_path(family: str, bold: bool = False) -> str | None:
    """The file for a family (or its stand-in), or None when this machine has neither."""
    from matplotlib import font_manager
    name = STAND_INS.get(family.lower(), family)
    try:
        return str(font_manager.findfont(
            font_manager.FontProperties(family=name, weight="bold" if bold else "normal"), fallback_to_default=False))
    except ValueError:
        return None


@lru_cache(maxsize=None)
def font(family: str, bold: bool, size: int):
    from PIL import ImageFont
    path = font_path(family, bold) or font_path("DejaVu Sans", bold)
    return ImageFont.truetype(path, size)


def width(text: str, size: float, family: str = "Liberation Sans", bold: bool = False) -> float:
    """Width of one line in the unit of size (points in, points out; pixels in, pixels out)."""
    return font(family, bold, 200).getlength(text) / 200 * size


def px(text: str, size: float, bold: bool = False, serif: bool = False) -> float:
    """Width on a web page, with 8% spare because the reader's system font isn't ours."""
    return width(text, size, "Liberation Serif" if serif else "Liberation Sans", bold) * 1.08


def lines(text: str, size: float, box: float, family: str = "Liberation Sans", bold: bool = False) -> int:
    """How many lines text takes in a box this wide, breaking at normal spaces only."""
    n, cur, space = 1, 0.0, width(" ", size, family, bold)
    for word in text.split(" "):
        w = width(word, size, family, bold)
        if cur and cur + space + w > box:
            n, cur = n + 1, w
        else:
            cur += (space if cur else 0) + w
    return n


def chart_clashes(fig) -> list:
    """Text in a matplotlib figure that overlaps other text or runs off the picture. The file checkers only see a
    picture, so this has to happen while the figure is still open."""
    fig.canvas.draw()
    from matplotlib.text import Text
    unseen = set()      # matplotlib keeps labels for ticks past the ends of an axis, and never draws them
    for ax in fig.axes:
        for axis in (ax.xaxis, ax.yaxis):
            lo, hi = sorted(axis.get_view_interval())
            slack = (hi - lo) * 1e-6
            for tick in axis.get_major_ticks() + axis.get_minor_ticks():
                if not lo - slack <= tick.get_loc() <= hi + slack:
                    unseen |= {tick.label1, tick.label2}
    seen = []
    for t in fig.findobj(Text):
        if t not in unseen and t.get_visible() and t.get_text().strip():
            b = t.get_window_extent()
            if b.width > 1 and b.height > 1 and (t.axes is None or t.axes.get_visible()):
                seen.append((t.get_text().strip()[:24], b))
    W, H = fig.canvas.get_width_height()
    pad = fig.dpi / 72 * 2
    out = [f'"{s}" runs off the chart' for s, b in seen if b.x0 < -pad or b.y0 < -pad or b.x1 > W + pad or b.y1 > H + pad]
    for i, (s, a) in enumerate(seen):
        for q, b in seen[i + 1:]:
            if min(a.x1, b.x1) - max(a.x0, b.x0) > pad and min(a.y1, b.y1) - max(a.y0, b.y0) > pad:
                out.append(f'"{s}" and "{q}" overlap')
    return out
