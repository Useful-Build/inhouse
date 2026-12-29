"""pagekit: build one self-contained HTML page (dashboard, report page, one-pager) with static SVG charts.

    import sys; sys.path.insert(0, "<skill folder>/scripts")
    import pagekit as pk

Text you pass is escaped. Charts are drawn here as SVG that follows light and dark, so the page needs no script.
A chart isn't drawn until its row is: `row()` gives every chart its true width and evens out the heights, so a
two-bar chart doesn't leave a hole beside a tall one. Problems it can't even out are printed at once.

Written by Inhouse; sources in the NOTICE beside this skill.
"""
from __future__ import annotations

import html as _html
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import lines as _lines, px  # noqa: E402
from palette import Palette  # noqa: E402

PAGE, GAP, COLS = 1296, 32, 12          # content width on a wide screen, gutter, columns (px)
S, M, T, N, H = 12, 15, 19, 30, 44      # the five sizes: small, text, title, number, headline. Nothing in between.
TONES = ("mark", "accent", "pale", "prev", "good", "bad", "warn", "ink", "muted", "s1", "s2", "s3", "s4", "s5")
LOOKS = ("report", "monitor", "brand")
_said: list[str] = []


def warn(msg: str) -> None:
    """Say it where the mistake was made: late feedback is fixed less often."""
    if msg not in _said:
        _said.append(msg)
        print("WARN ", msg)


def span_px(n: int) -> float:
    return n * (PAGE - (COLS - 1) * GAP) / COLS + (n - 1) * GAP


CSS = """
:root{color-scheme:light dark;%(tokens)s
--sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--serif:"Iowan Old Style",Charter,"Sitka Text",Cambria,Georgia,serif;--head:var(--%(head)s)}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:400 15px/1.5 var(--sans);-webkit-font-smoothing:antialiased}
main{max-width:1360px;margin:0 auto;padding:0 32px 64px}
h1,h2,p,ol,ul{margin:0;padding:0}
.mast{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding:24px 0 0;color:var(--muted)}
.mast b{color:var(--ink);font-weight:600}
.top{padding:48px 0 40px;max-width:960px}
h1{font:%(h1w)s 44px/1.12 var(--head);letter-spacing:-.012em;text-wrap:balance}
.lede{color:var(--muted);margin-top:16px;max-width:88ch;text-wrap:pretty}
.kpis{display:grid;grid-template-columns:var(--cols);column-gap:32px;margin:0 0 48px}
.kpi{display:flex;flex-direction:column;min-width:0}
.kpi-label,.kpi-sub{color:var(--muted)}
.kpi-value{font-size:30px;font-weight:600;line-height:1.2;letter-spacing:-.015em;white-space:nowrap}
.lead .kpi-value{font-size:44px;line-height:1.12;color:var(--mark)}
.spark{display:block;width:100%%;height:auto;margin-top:auto;padding-top:16px;overflow:visible}
.kpi-top{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:24px;align-items:center}.kpi-top .spark{padding:0;margin:0;max-width:240px}
.meter{display:block;width:100%%;height:8px;margin:16px 0 4px}
.good{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}.flat{color:var(--muted)}
.findings{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:24px 32px;margin:0 0 48px;list-style:none}
.findings b{display:block;font-weight:600}
.row{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:48px 32px;margin:0 0 48px}
.panel{min-width:0;grid-column:span var(--span)}
.panel h2{font-size:19px;font-weight:600;line-height:1.3;text-wrap:balance}
.sub{color:var(--muted);margin:4px 0 24px}
.note{color:var(--muted);font-size:12px;margin-top:16px}
.empty{color:var(--muted);padding:24px 0}
.chart>svg{display:block;width:100%%;height:auto;overflow:visible}
.ax{font-size:12px;fill:var(--muted)}.dl{font-size:15px;font-weight:600}
.gl{stroke:var(--line)}.base{stroke:var(--prev)}
.ln{fill:none;stroke-linejoin:round;stroke-linecap:round;stroke-width:2.5}.thin{stroke-width:1.5}.part{stroke-dasharray:2 6}
.limit{stroke:var(--ink);stroke-width:1.5}.lead-line{stroke:var(--muted)}
.hit{fill:transparent}.hit:hover{fill:var(--wash)}
%(tones)s
.ranked{list-style:none;font-variant-numeric:tabular-nums}
.ranked li{display:grid;grid-template-columns:minmax(0,1fr) auto 48px var(--cw);column-gap:16px;align-content:center;height:var(--pitch)}
.ranked li>span{white-space:nowrap}
.ranked .val,.ranked .shr,.ranked .chg{text-align:right}.ranked .val{font-weight:600}.ranked .shr{color:var(--muted)}
.ranked svg{grid-column:1/-1;display:block;width:100%%;height:4px;margin-top:4px}
.bars{display:grid;grid-template-columns:var(--nw) minmax(0,1fr) auto;column-gap:16px;align-items:center;font-variant-numeric:tabular-nums}
.bars .nm{line-height:1.2}.bars small{display:block;color:var(--muted);font-size:12px}
.bars svg{display:block;width:100%%;height:var(--pitch)}
.bars .v{text-align:right;white-space:nowrap;font-weight:600}.bars .v small{font-weight:400}
.scale{grid-column:2;position:relative;height:20px;color:var(--muted);font-size:12px;white-space:nowrap}
.scale span{position:absolute;transform:translateX(-50%%)}.scale span.l{transform:none}.scale span.r{transform:translateX(-100%%)}
.scale .lim{color:var(--ink);font-weight:600}
.key{display:flex;flex-wrap:wrap;gap:8px 24px;color:var(--muted);margin:0 0 16px}
.key i{display:inline-block;vertical-align:middle;width:16px;height:8px;margin-right:8px}
.key i.tick{width:2px;height:12px;background:var(--ink)}
table{width:100%%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{font-size:12px;font-weight:600;color:var(--muted);text-align:left;vertical-align:bottom;padding:8px 16px 8px 0;border-bottom:1px solid var(--ink)}
td{padding:8px 16px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}
th:last-child,td:last-child{padding-right:0}.n{text-align:right}td.call{font-weight:600;white-space:nowrap}
tr.total td{font-weight:600;border-top:1px solid var(--ink);border-bottom:0}
.whatif label{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:0 0 16px}.whatif input{flex:1 1 160px;accent-color:var(--mark)}.whatif output{font-weight:600}
.notes{color:var(--muted);font-size:12px;max-width:110ch}.notes p{margin:0 0 4px}
%(look)s
@media (max-width:960px){
main{padding:0 16px 48px}.top{padding:32px 0}h1{font-size:30px}.lead .kpi-value{font-size:30px}
.panel{grid-column:span 12}.findings{grid-template-columns:1fr}
.kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:24px 16px}.kpi.lead{grid-column:span 2}
.chart{overflow-x:auto}.chart>svg{min-width:560px}.wide{overflow-x:auto}.wide table{min-width:560px}}
@page{size:A4 landscape;margin:12mm}
@media print{
:root{color-scheme:light}main{max-width:none;padding:0}.hit{display:none}
.panel,.kpis,.findings li,tr{break-inside:avoid}
svg,.field,.kpis{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
"""
# Three structures, not three colours. Each separates its sections one way only.
LOOK_CSS = {
    # read top to bottom: one rule in the main colour over the numbers, a hairline opens each section
    "report": ".kpis{border-top:2px solid var(--mark);padding-top:16px}.panel{border-top:1px solid var(--line);padding-top:16px}",
    # glance and act: numbers on one pale band of the palette, everything else separated by space
    "monitor": "h1{font-size:30px;line-height:1.2}.top{padding:24px 0}.kpis{background:var(--wash);padding:24px;border-radius:8px}"
               ".kpis,.findings,.row{margin-bottom:40px}",
    # show someone: one field in the main colour holds the answer and its numbers, the rest stays plain
    "brand": ".field{background:var(--field);color:var(--on)}.field .in{max-width:1360px;margin:0 auto;padding:0 32px 40px}"
             ".field .mast,.field .mast b,.field .lede,.field .kpi-label,.field .kpi-sub,.field .flat{color:var(--on-soft)}"
             ".field .lead .kpi-value{color:var(--on)}.field .spark .f-mark{fill:var(--on)}.field .spark .s-mark{stroke:var(--on)}.field .spark .s-pale{stroke:var(--on-soft)}"
             ".field .good,.field .bad{color:var(--on);font-weight:600}.field .kpis{margin:0}main{padding-top:48px}"
             "@media (max-width:960px){.field .in{padding:0 16px 32px}}",
}


def stylesheet(p: Palette, look: str, head: str | None) -> str:
    decl = "".join(f"\n--{k}:light-dark({p.light[k]},{p.dark[k]});" for k in p.light)
    decl += f"\n--field:{p.field};\n--on:{p.on_field};\n--on-soft:{p.on_field_soft};"
    tones = "".join(f".f-{t}{{fill:var(--{t})}}.s-{t}{{stroke:var(--{t})}}" for t in TONES + ("line", "page"))
    head = head or "sans"
    return (CSS % {"tokens": decl, "tones": tones, "head": head, "h1w": 500 if head == "serif" else 600,
                   "look": LOOK_CSS[look]}).strip()


# ---------------------------------------------------------------------------------------------------------- numbers
def esc(s) -> str:
    return _html.escape("" if s is None else str(s), quote=True)


def _missing(v) -> bool:
    return v is None or (isinstance(v, float) and math.isnan(v))


def num(v, decimals: int = 0, compact: bool = False) -> str:
    """12,480; compact 48.2k. Compact values are cut, never rounded up: 999,999 is 999.9k, not 1.0M."""
    if _missing(v):
        return "-"
    a = abs(v)
    s = f"{a:,.{0 if compact else decimals}f}"
    if compact and a >= 1e4:
        size, suffix = next((z, x) for z, x in ((1e9, "B"), (1e6, "M"), (1e3, "k")) if a >= z)
        s = f"{math.floor(a / size * 10) / 10:g}{suffix}"
    return ("−" if v < 0 and s.strip("0.,") else "") + s


def money(v, decimals: int = 0, compact: bool = False, cur: str = "€") -> str:
    s = num(v, decimals, compact)
    return s if s == "-" else ("−" + cur + s[1:] if s[0] == "−" else cur + s)


def pct(frac, decimals: int = 1) -> str:
    """0.129 -> 12.9%. A tiny share shows as <0.1%, never 0.0%."""
    if _missing(frac):
        return "-"
    if frac == 0:
        return "0%"
    sign, least = "−" if frac < 0 else "", 10 ** -decimals
    return f"{sign}<{least:g}%" if abs(frac) * 100 < least else f"{sign}{abs(frac) * 100:.{decimals}f}%"


def plural(n, word: str, words: str | None = None) -> str:
    return f"{num(n)} {word if n == 1 else (words or word + 's')}"


def delta(cur, prev, period: str = "", *, fmt=None, good: str = "up", kind: str = "pct", counts: bool | None = None,
          short: bool = False) -> str:
    """The change beside a number: "▲ 8.0% vs 212 in May". Coloured by what it means, not by its direction.

    good: "up" (sales), "down" (refunds, cost per order) or "neutral" (spend, visits: no verdict, no colour).
    kind: "pct", "pts" (a rate in percentage points; pass fractions) or "abs".
    counts: a count under 5 shows "was 2" instead of a dramatic percentage. That holds for things you count, not for
    ratios or money: left as None it applies only when both numbers are whole-number types (int), so €4.20 per €1
    against €5.00 is a real 16.0% fall.
    short: arrow and size only, for lists and tables. There only the bad changes are coloured, so they stand out.
    """
    fmt = fmt or num
    if _missing(cur):
        return '<span class="flat">No data</span>'
    if _missing(prev):
        return '<span class="flat">New</span>'
    diff = cur - prev
    if counts is None:
        counts = all(isinstance(v, int) or type(v).__name__.startswith(("int", "uint")) for v in (cur, prev))
    vs = "" if short else f" vs {fmt(prev)}" + (f" in {period}" if period else "")
    if kind == "pct" and (prev == 0 or (counts and abs(prev) < 5)):
        return f'<span class="flat">was {esc(fmt(prev))}{esc(" in " + period if period and not short else "")}</span>'
    size = {"pct": lambda: f"{abs(diff / prev) * 100:.1f}%", "pts": lambda: f"{abs(diff) * 100:.1f} pts",
            "abs": lambda: fmt(abs(diff))}[kind]()
    if not size.strip("0., %pts€$£"):
        return f'<span class="flat">No change{esc(vs)}</span>'
    cls = "flat" if good == "neutral" else "good" if (diff > 0) == (good == "up") else "bad"
    if short and cls == "good":
        cls = "ok"
    return f'<span class="{cls}">{"▲" if diff > 0 else "▼"} {esc(size)}</span><span class="flat">{esc(vs)}</span>'


# ---------------------------------------------------------------------------------------------------------- parts
class Part:
    """A chart or table that knows how tall it can be. size(w) -> (least, most) px; draw(w, h) -> markup."""

    def __init__(self, size, draw):
        self.size, self.draw = size, draw


def html(markup: str, height: float) -> Part:
    """Your own markup (an SVG the kit lacks) in a panel. height: about how tall it is at full width, in px."""
    return Part(lambda w: (height, height), lambda w, h: markup)


def empty(text: str) -> Part:
    """"No refunds in this period", in place of an empty chart."""
    return html(f'<p class="empty">{esc(text)}</p>', 72)


def _data(key, values) -> str:
    if not key:
        return ""
    return f' data-key="{esc(key)}" data-values="{esc(json.dumps([None if _missing(v) else v for v in values], default=float))}"'


def ticks(vmax: float, n: int = 4) -> list:
    if vmax <= 0:
        return [0.0, 1.0]
    p = 10 ** math.floor(math.log10(vmax / n))
    step = next(m * p for m in (1, 2, 2.5, 5, 10) if m * p * n >= vmax - 1e-9)
    return [round(step * i, 10) for i in range(math.ceil(vmax / step - 1e-9) + 1)]


def _r(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".")


def _runs(points) -> list:
    """Point strings for the unbroken stretches (a None is a gap, never a line to zero)."""
    out, cur = [], []
    for p in [*points, None]:
        if p is None:
            if len(cur) > 1:
                out.append(" ".join(cur))
            cur = []
        else:
            cur.append(f"{_r(p[0])},{_r(p[1])}")
    return out


def lines(labels: list, series: dict, *, highlight: str | None = None, prev: dict | None = None, fmt=num, axis_fmt=None,
          partial_from: int | None = None, notes: list = (), limit: tuple | None = None, key: str | None = None,
          aria: str | None = None, tall: tuple = (240, 380)) -> Part:
    """Lines over time, named at their right end. One highlighted series, the others pale.

    series: {"June": [..]} or several names. highlight: the one the title is about (default: the first).
    prev: {"May": [..]}: the earlier period, solid and grey on the same x. Dashed means one thing only: unfinished or
    projected, from index partial_from. notes: [(index, "Best day, 12 June")]. limit: (value, "Break-even €2.50").
    key: names the highlighted series' numbers for the check. A gap in the data is None. The y axis starts at zero.
    """
    axis_fmt = axis_fmt or fmt
    names, n = list(series), len(labels)
    hi = highlight or names[0]
    if len(names) > 5:
        warn(f"lines: {len(names)} series. Show the top 4 and group the rest as Other")
    if n < 4:
        warn(f"lines: only {n} points. A sentence or bars() says it better")
    every = {**(prev or {}), **series}
    vals = [v for s in every.values() for v in s if not _missing(v)] + ([limit[0]] if limit else [])
    tv = ticks(max(vals) if vals else 1)

    def draw(w, h):
        ends_txt = {k: f"{k} {fmt([v for v in s if not _missing(v)][-1])}" for k, s in every.items()}
        l = max(px(axis_fmt(t), S) for t in tv) + 12
        r = max(px(t, M, True) for t in ends_txt.values()) + 20
        t0, b = 28, 32
        iw, ih = w - l - r, h - t0 - b
        x = lambda i: l + (i * iw / (n - 1) if n > 1 else iw / 2)
        y = lambda v: t0 + ih * (1 - v / tv[-1])
        o = []
        for t in tv:
            o.append(f'<line class="{"base" if t == 0 else "gl"}" x1="{_r(l)}" x2="{_r(l + iw)}" y1="{_r(y(t))}" y2="{_r(y(t))}"/>'
                     f'<text class="ax" x="{_r(l - 8)}" y="{_r(y(t) + 4)}" text-anchor="end">{esc(axis_fmt(t))}</text>')
        step = max(1, math.ceil(n * (max(px(str(s), S) for s in labels) + 24) / iw))
        for i in range(0, n, step):
            o.append(f'<text class="ax" x="{_r(x(i))}" y="{_r(h - 8)}" text-anchor="{"start" if i == 0 else "middle"}">{esc(labels[i])}</text>')
        for i in range(n):  # hover bands under the lines
            x0, x1 = (l if i == 0 else (x(i - 1) + x(i)) / 2), (l + iw if i == n - 1 else (x(i) + x(i + 1)) / 2)
            tip = "\n".join([str(labels[i])] + [f"{k}: {fmt(s[i])}" for k, s in every.items() if i < len(s) and not _missing(s[i])])
            o.append(f'<rect class="hit" x="{_r(x0)}" y="{t0}" width="{_r(x1 - x0)}" height="{_r(ih)}"><title>{esc(tip)}</title></rect>')
        taken = []  # label boxes already placed, so a note never lands on one
        if limit:
            o.append(f'<line class="limit" x1="{_r(l)}" x2="{_r(l + iw)}" y1="{_r(y(limit[0]))}" y2="{_r(y(limit[0]))}"/>'
                     f'<text class="ax" x="{_r(l + 4)}" y="{_r(y(limit[0]) - 6)}">{esc(limit[1])}</text>')
            taken.append((l, y(limit[0]) - 18, l + 4 + px(limit[1], S), y(limit[0])))
        ends = []
        for k, s in sorted(every.items(), key=lambda kv: kv[0] == hi):
            on, before = k == hi, prev and k in prev
            tone = "mark" if on else "prev" if before else ("pale" if len(names) > 2 else "prev")
            pts = [None if _missing(v) else (x(i), y(v)) for i, v in enumerate(s)]
            cut = len(s) if partial_from is None or before else partial_from
            for seg in _runs(pts[:cut]):
                o.append(f'<polyline class="ln {"" if on else "thin "}s-{tone}" points="{seg}"/>')
            for seg in _runs([None] * max(0, cut - 1) + pts[max(0, cut - 1):] if cut < len(s) else []):
                o.append(f'<polyline class="ln {"" if on else "thin "}part s-{tone}" points="{seg}"/>')
            ex, ey = [p for p in pts if p][-1]
            o.append(f'<circle class="f-{tone}" cx="{_r(ex)}" cy="{_r(ey)}" r="4"/>')
            ends.append([ey, k, on])
        ends.sort(key=lambda e: e[0])
        for i in range(1, len(ends)):
            ends[i][0] = max(ends[i][0], ends[i - 1][0] + 20)
        over = ends[-1][0] - (h - b + 4)
        if over > 0:
            for e in ends:
                e[0] -= over
        for ey, k, on in ends:
            o.append(f'<text class="dl f-{"ink" if on else "muted"}" x="{_r(l + iw + 12)}" y="{_r(ey + 5)}">{esc(ends_txt[k])}</text>')
        for i, text in notes:
            px_, py, tw = x(i), y(series[hi][i]), px(text, S)
            left = max(l, min(px_ - tw / 2, l + iw - tw))
            for ty in (py - 24, py - 44, py + 32, py + 52):
                box = (left, ty - 12, left + tw, ty + 4)
                if ty - 12 > 0 and ty < h - b and not any(box[0] < q[2] and q[0] < box[2] and box[1] < q[3] and q[1] < box[3] for q in taken):
                    break
            taken.append(box)
            o.append(f'<line class="lead-line" x1="{_r(px_)}" x2="{_r(px_)}" y1="{_r(ty + 6 if ty < py else ty - 12)}" y2="{_r(py - 6 if ty < py else py + 6)}"/>'
                     f'<text class="ax" x="{_r(left)}" y="{_r(ty)}">{esc(text)}</text>')
        cv = [(i, v) for i, v in enumerate(series[hi]) if not _missing(v)]
        top = max(cv, key=lambda q: q[1])
        said = aria or (f"{hi}: {fmt(cv[0][1])} at {labels[cv[0][0]]} to {fmt(cv[-1][1])} at {labels[cv[-1][0]]}, highest "
                        f"{fmt(top[1])} at {labels[top[0]]}. " + ". ".join(v + " at the end" for k, v in ends_txt.items() if k != hi))
        return (f'<div class="chart"><svg viewBox="0 0 {_r(w)} {_r(h)}" role="img" aria-label="{esc(said)}"'
                f'{_data(key, series[hi])}>{"".join(o)}</svg></div>')
    return Part(lambda w: tall, draw)


def columns(labels: list, values: list, *, highlight: str | None = None, fmt=num, partial: str | None = None,
            limit: tuple | None = None, key: str | None = None, aria: str = "", tall: tuple = (220, 340)) -> Part:
    """Columns for up to 12 periods, values on top. partial: the label of an unfinished period (outlined, not filled).
    limit: (value, "Target 400")."""
    top = max([v for v in values if not _missing(v)] + ([limit[0]] if limit else [0])) or 1
    if len(values) > 12:
        warn("columns: more than 12 periods. Use lines()")

    def draw(w, h):
        step, base = w / max(1, len(values)), h - 28
        bw = min(64, step * 0.62)
        y = lambda v: 24 + (base - 24) * (1 - v / top)
        o = [f'<line class="base" x1="0" x2="{_r(w)}" y1="{_r(base)}" y2="{_r(base)}"/>']
        for i, (lab, v) in enumerate(zip(labels, values)):
            cx = step * (i + .5)
            tone = "mark" if highlight in (None, lab) else "pale"
            if not _missing(v):
                box = f'x="{_r(cx - bw / 2)}" width="{_r(bw)}" y="{_r(y(v))}" height="{_r(max(0, base - y(v)))}"'
                cls = f's-{tone}" fill="none" stroke-dasharray="4 4' if lab == partial else f'f-{tone}'
                o.append(f'<rect class="{cls}" {box}><title>{esc(lab)}: {esc(fmt(v))}{" so far" if lab == partial else ""}</title></rect>')
            o.append(f'<text class="ax" x="{_r(cx)}" y="{_r((y(v) if not _missing(v) else base) - 8)}" text-anchor="middle">{esc(fmt(v))}</text>'
                     f'<text class="ax" x="{_r(cx)}" y="{_r(h - 8)}" text-anchor="middle">{esc(lab)}</text>')
        if limit:
            o.append(f'<line class="limit" x1="0" x2="{_r(w)}" y1="{_r(y(limit[0]))}" y2="{_r(y(limit[0]))}"/>'
                     f'<text class="ax" x="{_r(w)}" y="{_r(y(limit[0]) - 6)}" text-anchor="end">{esc(limit[1])}</text>')
        said = aria or "; ".join(f"{a} {fmt(v)}" for a, v in zip(labels, values))
        return (f'<div class="chart"><svg viewBox="0 0 {_r(w)} {_r(h)}" role="img" aria-label="{esc(said)}"{_data(key, values)}>'
                f'{"".join(o)}</svg></div>')
    return Part(lambda w: tall, draw)


def _pitched(rows: int, extra: float, lo: float, hi: float):
    return lambda w: (rows * lo + extra, rows * hi + extra)


def _bar_rows(rows, top, aria, key, scale, limit, inner):
    """Shared by bars() and bullets(): name, a drawing on 0..100, the value; the row height stretches to its neighbour."""
    if limit and scale is None:
        scale = []
    sub = any(r.get("sub") or r.get("note") for r in rows)
    extra = 24 if scale is not None else 0

    def draw(w, h):
        pitch = max(24, (h - extra) / max(1, len(rows)))
        nw = min(w * 0.42, max(max(px(r["name"], M), px(r.get("sub", ""), S)) for r in rows))
        o = []
        for r in rows:
            tip = esc(r.get("tip") or f'{r["name"]}: {r["shown"]}')
            mid, th = pitch / 2, min(24, pitch * 0.55)
            lim = (f'<line class="limit" x1="{_r(limit[0] / top * 100)}" x2="{_r(limit[0] / top * 100)}" y1="0" y2="{_r(pitch)}" '
                   f'vector-effect="non-scaling-stroke"/>' if limit else "")
            small = lambda k: f'<small>{esc(r[k])}</small>' if r.get(k) else ""
            o.append(f'<span class="nm" title="{tip}">{esc(r["name"])}{small("sub")}</span>'
                     f'<svg viewBox="0 0 100 {_r(pitch)}" preserveAspectRatio="none" aria-hidden="true"><title>{tip}</title>{inner(r, mid, th)}{lim}</svg>'
                     f'<span class="v">{esc(r["shown"])}{small("note")}</span>')
        if scale is not None:
            marks = [(a, t, "") for a, t in scale] + ([(limit[0], limit[1], "lim")] if limit else [])
            side = lambda a: "l" if a / top < .08 else "r" if a / top > .85 else ""
            o.append('<div class="scale">' + "".join(
                f'<span class="{c} {side(a)}" style="left:{_r(a / top * 100)}%">{esc(t)}</span>' for a, t, c in marks) + "</div>")
        return (f'<div class="bars" role="img" aria-label="{esc(aria)}" style="--pitch:{_r(pitch)}px;--nw:{_r(nw)}px"'
                f'{_data(key, [r["value"] for r in rows])}>{"".join(o)}</div>')
    return Part(_pitched(len(rows), extra, 40 if sub else 32, 56), draw)


def bars(rows: list, *, aria: str = "", key: str | None = None, highlight: str | None = None, sort: bool = True,
         limit: tuple | None = None, x_max: float | None = None) -> Part:
    """Horizontal bars, largest first, each value written at the right.

    rows: {"name", "value", "shown", "prev", "sub", "note", "tone", "tip"}. prev draws a tick at the earlier value,
    tied to the bar's end by a thin line. limit: (value, "Break-even €2.50") draws one line through all bars: use it
    whenever the reader's question is "is this enough?". highlight: the bar the title is about; the rest go pale.
    """
    rows = sorted(rows, key=lambda r: -r["value"]) if sort else list(rows)
    if any(r["value"] < 0 for r in rows):
        raise ValueError("bars() starts at zero: for gains and losses use changes()")
    top = x_max or max([max(r["value"], r.get("prev") or 0) for r in rows] + [limit[0] if limit else 0]) or 1

    def inner(r, mid, th):
        w = min(r["value"], top) / top * 100
        tone = r.get("tone") or ("mark" if highlight in (None, r["name"]) else "pale")
        o = f'<rect class="f-{tone}" y="{_r(mid - th / 2)}" height="{_r(th)}" width="{_r(w)}"/>'
        if r.get("prev") is not None:
            p = min(r["prev"], top) / top * 100
            o += (f'<line class="s-prev" x1="{_r(w)}" x2="{_r(p)}" y1="{_r(mid)}" y2="{_r(mid)}" vector-effect="non-scaling-stroke"/>' if p > w else "")
            # a page-coloured edge, so the tick shows on a dark bar too
            o += (f'<line class="s-page" stroke-width="6" x1="{_r(p)}" x2="{_r(p)}" y1="{_r(mid - th / 2)}" y2="{_r(mid + th / 2)}" vector-effect="non-scaling-stroke"/>' if p < w else "")
            o += (f'<line class="s-ink" stroke-width="2" x1="{_r(p)}" x2="{_r(p)}" y1="{_r(mid - th / 2 - 3)}" y2="{_r(mid + th / 2 + 3)}" '
                  f'vector-effect="non-scaling-stroke"/>')
        return o
    return _bar_rows(rows, top, aria or "; ".join(f'{r["name"]} {r["shown"]}' for r in rows), key, None, limit, inner)


def changes(rows: list, *, good: str = "up", aria: str = "", key: str | None = None) -> Part:
    """Gains and losses from a middle line, biggest gain first. rows: {"name", "value" (+/-), "shown", "sub"}.
    good: "up", "down" or "neutral" decides which side is the problem colour; the other side stays quiet."""
    rows = sorted(rows, key=lambda r: -r["value"])
    lo, hi = min(0, *[r["value"] for r in rows]), max(0, *[r["value"] for r in rows])
    size = (hi - lo) or 1
    zero = -lo / size * 100

    def inner(r, mid, th):
        w = abs(r["value"]) / size * 100
        bad = good != "neutral" and (r["value"] < 0) == (good == "up")
        return (f'<rect class="f-{"bad" if bad else "mark"}" x="{_r(zero if r["value"] >= 0 else zero - w)}" y="{_r(mid - th / 2)}" height="{_r(th)}" width="{_r(w)}"/>'
                f'<line class="base" x1="{_r(zero)}" x2="{_r(zero)}" y1="0" y2="{_r(mid * 2)}" vector-effect="non-scaling-stroke"/>')
    return _bar_rows(rows, 1, aria or "; ".join(f'{r["name"]} {r["shown"]}' for r in rows), key, None, None, inner)


def bullets(rows: list, *, x_max: float, aria: str = "", key: str | None = None, scale: list | None = None) -> Part:
    """Each row against its own target: a bar and a target tick on a pale track. Never a gauge. A value past x_max is
    drawn to the end with a cut through it, so say in the panel's sub line where the scale stops.
    rows: {"name", "value", "shown", "target", "tone", "sub", "note"}. scale: [(30, "30 days")]."""
    def inner(r, mid, th):
        w, t = (min(v, x_max) / x_max * 100 for v in (r["value"], r["target"]))
        return (f'<rect class="f-line" y="{_r(mid - th / 2)}" height="{_r(th)}" width="100"/>'
                f'<rect class="f-{r.get("tone", "mark")}" y="{_r(mid - th / 4)}" height="{_r(th / 2)}" width="{_r(w)}"/>'
                + (f'<line class="s-page" stroke-width="4" x1="93" x2="94" y1="{_r(mid + th / 2)}" y2="{_r(mid - th / 2)}" vector-effect="non-scaling-stroke"/>' if r["value"] > x_max else "") +
                (f'<line class="s-page" stroke-width="6" x1="{_r(t)}" x2="{_r(t)}" y1="{_r(mid - th / 4)}" y2="{_r(mid + th / 4)}" vector-effect="non-scaling-stroke"/>' if t < w else "") +
                f'<line class="s-ink" stroke-width="2" x1="{_r(t)}" x2="{_r(t)}" y1="{_r(mid - th / 2)}" y2="{_r(mid + th / 2)}" vector-effect="non-scaling-stroke"/>')
    return _bar_rows(list(rows), x_max, aria or "; ".join(f'{r["name"]} {r["shown"]}' for r in rows), key, scale, None, inner)


def ranked(rows: list, *, total: float | None = None, key: str | None = None, highlight: str | None = None) -> Part:
    """Who is biggest and what share: name, value, share, change, a thin share bar. 3 to 8 rows.
    rows: {"name", "value", "shown", "delta" (from delta(short=True)) or "extra" (short text)}."""
    rows = sorted(rows, key=lambda r: -r["value"])
    total = total if total is not None else sum(r["value"] for r in rows)
    import re
    plain = lambda r: r.get("extra") or re.sub(r"<[^>]+>", "", r.get("delta", ""))
    cw = max([px(plain(r), M) for r in rows] + [0])

    def draw(w, h):
        o = []
        for r in rows:
            sh = r["value"] / total if total else 0
            tone = "mark" if highlight in (None, r["name"]) else "pale"
            o.append(f'<li><span>{esc(r["name"])}</span><span class="val">{esc(r["shown"])}</span><span class="shr">{esc(pct(sh, 0 if sh >= .01 else 1))}</span>'
                     f'<span class="chg">{esc(r["extra"]) if r.get("extra") else r.get("delta", "")}</span>'
                     f'<svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="f-line" width="100" height="4"/><rect class="f-{tone}" width="{_r(sh * 100)}" height="4"/></svg></li>')
        return (f'<ol class="ranked" style="--pitch:{_r(h / max(1, len(rows)))}px;--cw:{_r(cw)}px"{_data(key, [r["value"] for r in rows])}>{"".join(o)}</ol>')
    return Part(_pitched(len(rows), 0, 44, 60), draw)


def table(head: list, rows: list, *, numeric: list, total: list | None = None, key: str | None = None,
          values: list | None = None) -> Part:
    """The numbers to look up, 15 rows at most. A cell is text, or (markup, True) for delta(). numeric: one bool a column.
    key, values: one column's exact numbers, for the check."""
    if len(rows) > 15:
        warn(f"table: {len(rows)} rows. Keep 15 and offer the rest as a spreadsheet")

    def cell(c, i, tag="td"):
        inner = c[0] if isinstance(c, tuple) else esc(c)
        return f'<{tag}{" class=n" if numeric[i] else ""}>{inner}</{tag}>'.replace("class=n", 'class="n"')
    line = lambda r, tag="td", cls="": f'<tr{cls}>' + "".join(cell(c, i, tag) for i, c in enumerate(r)) + "</tr>"
    body = "".join(line(r) for r in rows) + (line(total, cls=' class="total"') if total else "")
    doc = f'<div class="wide"><table{_data(key, values) if key else ""}><thead>{line(head, "th")}</thead><tbody>{body}</tbody></table></div>'
    high = 35 + (len(rows) + bool(total)) * 40
    return Part(lambda w: (high, high), lambda w, h: doc)


def decisions(rows: list, *, head: tuple = ("", "Do", "Because")) -> Part:
    """The answer to "what should we do?": one line per item with a call and its reason, the numbers included.
    rows: {"name", "call" ("Close on Mondays"), "why", "tone" ("bad" or "warn" only where it needs attention)}."""
    body = "".join(f'<tr><td class="call">{esc(r["name"])}</td><td class="call {esc(r.get("tone", ""))}">{esc(r["call"])}</td><td>{esc(r["why"])}</td></tr>' for r in rows)
    doc = f'<div class="wide"><table><thead><tr>{"".join(f"<th>{esc(h)}</th>" for h in head)}</tr></thead><tbody>{body}</tbody></table></div>'

    def size(w):
        room = w - max(px(r["name"], M, True) for r in rows) - max(px(r["call"], M, True) for r in rows) - 32
        high = 35 + sum(18 + 22 * _lines(r["why"], M * 1.08, max(120, room)) for r in rows)
        return high, high
    return Part(size, lambda w, h: doc)


def what_if(rows: list, *, label: str, value: float, lo: float = 0, hi: float = 100, step: float = 5, unit: str = "%", cur: str = "€",
            head: tuple = ("", "Left after costs", ""), good: str = "Pays back", bad: str = "Loses money") -> Part:
    """An assumption the reader can move, when the answer turns on a number the data doesn't hold (a product margin).
    Each row shows income x assumption - cost, with a verdict. rows: {"name", "income", "cost"}. value: your starting
    assumption; the label must say it is one ("Product margin (our assumption: move it)"). The page's only script."""
    def result(r):
        return r["income"] * value / 100 - r["cost"]
    body = "".join(
        f'<tr data-in="{float(r["income"])!r}" data-out="{float(r["cost"])!r}"><td class="call">{esc(r["name"])}</td><td class="n">{esc(money(result(r), cur=cur))}</td>'
        f'<td class="call{"" if result(r) >= 0 else " bad"}">{esc(good if result(r) >= 0 else bad)}</td></tr>' for r in rows)
    hd = "".join(f'<th{" class=n" if i == 1 else ""}>{esc(h)}</th>' for i, h in enumerate(head)).replace("class=n", 'class="n"')
    say = json.dumps([good, bad, cur, unit]).replace("<", "\\u003c")
    doc = (f'<div class="whatif"><label><span>{esc(label)}</span><input type="range" min="{lo:g}" max="{hi:g}" step="{step:g}" value="{value:g}"> <output>{value:g}{esc(unit)}</output></label>'
           f'<table><thead><tr>{hd}</tr></thead><tbody>{body}</tbody></table></div>'
           f'<script>(()=>{{const w=document.currentScript.previousElementSibling,i=w.querySelector("input"),o=w.querySelector("output"),[g,b,c,u]={say};'
           f'i.oninput=()=>{{o.value=i.value+u;for(const r of w.querySelectorAll("tbody tr")){{const v=r.dataset.in*i.value/100-r.dataset.out,t=r.cells;'
           f't[1].textContent=(v<0?"−":"")+c+Math.round(Math.abs(v)).toLocaleString("en-US");t[2].textContent=v<0?b:g;t[2].className=v<0?"call bad":"call"}}}}}})()</script>')
    high = 48 + 35 + len(rows) * 40
    return Part(lambda w: (high, high), lambda w, h: doc)


# ---------------------------------------------------------------------------------------------------------- page pieces
def sparkline(values: list, *, aria: str, split: int | None = None, partial_from: int | None = None) -> str:
    """The shape behind one KPI: 8 or more points, no axes. Only where the shape says what the change doesn't.
    split: the index where the current period starts; before it the line is pale."""
    pts = [v for v in values if not _missing(v)]
    if len(pts) < 8:
        warn(f"sparkline ({aria[:40]}): {len(pts)} points say nothing the change doesn't. Leave it out")
    lo, size, n, cut = min(pts), (max(pts) - min(pts)) or 1, len(values), split or 0
    at = [None if _missing(v) else (2 + i * 234 / max(1, n - 1), 4 + 32 * (1 - (v - lo) / size)) for i, v in enumerate(values)]
    end = partial_from if partial_from is not None else n
    o = [f'<polyline class="ln thin s-pale" points="{s}"/>' for s in _runs(at[:cut + 1] if cut else [])]
    o += [f'<polyline class="ln s-mark" points="{s}"/>' for s in _runs(at[cut:end])]
    o += [f'<polyline class="ln part s-mark" points="{s}"/>' for s in _runs(at[end - 1:] if end < n else [])]
    x, y = [p for p in at if p][-1]
    return (f'<svg class="spark" viewBox="0 0 240 40" role="img" aria-label="{esc(aria)}"><title>{esc(aria)}</title>{"".join(o)}'
            f'<circle class="f-mark" cx="{_r(x)}" cy="{_r(y)}" r="3.5"/></svg>')


def meter(value: float, target: float, note: str) -> str:
    """Progress to a target under a KPI: a thin bar with a tick at the target."""
    top = max(value, target) * 1.05 or 1
    return (f'<svg class="meter" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="{esc(note)}"><title>{esc(note)}</title>'
            f'<rect class="f-line" width="100" height="8"/><rect class="f-mark" height="8" width="{_r(value / top * 100)}"/>'
            f'<line class="s-ink" stroke-width="2" x1="{_r(target / top * 100)}" x2="{_r(target / top * 100)}" y1="0" y2="8" vector-effect="non-scaling-stroke"/></svg>'
            f'<div class="kpi-sub">{esc(note)}</div>')


def kpi(label: str, shown: str, *, key: str | None = None, value=None, change: str = "", context: str = "",
        under: str = "", lead: bool = False) -> dict:
    """One number. shown: as printed; value: exact (the check compares them). change: from delta(). context: a muted
    line when there is no earlier period ("of 10 products"). under: sparkline() or meter(). lead: the number the
    headline is about (one per page)."""
    if not (change or context or under):
        warn(f'kpi "{label}": a number with nothing to compare it to. Add a change, a target or a context line')
    return dict(label=label, shown=shown, key=key, value=value, change=change, context=context, under=under, lead=lead)


def kpi_row(tiles: list) -> str:
    """2 to 5 numbers. The lead one is larger, comes first and gets more width."""
    tiles = sorted(tiles, key=lambda t: not t["lead"])
    leads, n = sum(t["lead"] for t in tiles), len(tiles)
    if leads != 1:
        warn(f"kpi_row: {leads} lead numbers. Mark exactly one, the one the headline is about")
    if not 2 <= n <= 5:
        warn(f"kpi_row: {n} numbers. Use 2 to 5")
    fr = [1.6 if t["lead"] else 1 for t in tiles]
    unit = (PAGE - GAP * (n - 1)) / sum(fr)
    out = []
    for t, f in zip(tiles, fr):
        need = px(t["shown"], H if t["lead"] else N, True)
        if need > unit * f:
            warn(f'kpi "{t["label"]}": {t["shown"]} needs {need:.0f} px, its tile has {unit * f:.0f}. Use a compact value')
        data = f' data-key="{esc(t["key"])}" data-value="{esc(json.dumps(t["value"], default=float))}"' if t["key"] else ""
        sub = t["change"] + (f'<span class="flat">{" " if t["change"] else ""}{esc(t["context"])}</span>' if t["context"] else "")
        value, under = f'<div class="kpi-value"{data}>{esc(t["shown"])}</div>', t["under"]
        if t["lead"] and 'class="spark"' in under and unit * f - need > 120:     # beside the number, so the other tiles don't gape
            value, under = f'<div class="kpi-top">{value}{under}</div>', ""
        out.append(f'<div class="kpi{" lead" if t["lead"] else ""}"><div class="kpi-label">{esc(t["label"])}</div>'
                   f'{value}<div class="kpi-sub">{sub}</div>{under}</div>')
    cols = " ".join(f"minmax(0,{f:g}fr)" for f in fr)
    return f'<section class="kpis" style="--cols:{cols}">{"".join(out)}</section>'


def findings(items: list) -> str:
    """2 to 4 findings: (the claim, one sentence of evidence). They carry what the charts can't: causes and links."""
    if not 2 <= len(items) <= 4:
        warn(f"findings: {len(items)}. Keep 2 to 4")
    lis = "".join(f"<li><b>{esc(a)}</b>{esc(b)}</li>" for a, b in items)
    return f'<ul class="findings" style="--n:{len(items)}">{lis}</ul>'


def panel(title: str, sub: str, body, *, span: int = 12, note: str = "") -> dict:
    """A chart or table under its finding. title: what the reader should see. sub: unit and period. span: of 12."""
    return dict(title=title, sub=sub, body=body if isinstance(body, Part) else html(body, 0), span=span, note=note)


def row(*panels: dict) -> str:
    """Panels side by side (spans add up to 12), drawn to one height as far as their content allows."""
    if sum(p["span"] for p in panels) != 12:
        warn(f'row "{panels[0]["title"][:40]}": spans add up to {sum(p["span"] for p in panels)}, not 12')
    plan = []
    for p in panels:
        w = span_px(p["span"])
        head = 25 * _lines(p["title"], T * 1.08, w, bold=True) + 28 + 22 * _lines(p["sub"], M * 1.08, w) + (34 if p["note"] else 0)
        plan.append((p, w, head, *p["body"].size(w)))
    target = max(head + lo for _, _, head, lo, _ in plan)
    out = []
    for p, w, head, lo, hi in plan:
        h = max(lo, min(hi, target - head))
        share = (head + h) / target
        if lo and share < 0.7:
            warn(f'"{p["title"][:48]}" fills {share:.0%} of its row and leaves a hole. Give it a taller neighbour\'s '
                 "place, pair it with something its size, or say it in a sentence")
        note = f'<p class="note">{esc(p["note"])}</p>' if p["note"] else ""
        out.append(f'<section class="panel" style="--span:{p["span"]}" data-w="{_r(w)}" data-h="{_r(head + h) if lo else ""}">'
                   f'<h2>{esc(p["title"])}</h2><p class="sub">{esc(p["sub"])}</p>{p["body"].draw(w, h)}{note}</section>')
    return f'<div class="row">{"".join(out)}</div>'


def key_line(items: list) -> str:
    """A small key for marks that can't be labelled directly: [("tick", "May"), ("pale", "Other studios")]."""
    sw = lambda t: '<i class="tick"></i>' if t == "tick" else f'<i style="background:var(--{esc(t)})"></i>'
    return '<p class="key">' + "".join(f"<span>{sw(t)}{esc(lab)}</span>" for t, lab in items) + "</p>"


def page(*, title: str, headline: str, lede: str, kpis: str = "", body: list = (), brand: str = "", stamp: str = "",
         notes: list = (), palette: dict, look: str = "report", head: str | None = None, lang: str = "en") -> str:
    """The document. headline: the answer in one sentence. lede: the source, the period, what the amounts mean.

    palette: the colours from your plan, {"accent": ..., "support": ..., "ink": ..., "ground": ...} (palette.py says what each
    does; accent is the least). The same dict goes to every file for this brand.
    look: "report" (read top to bottom, a hairline per section), "monitor" (watched often: compact, numbers on one
    band), "brand" (shown to others: the answer and its numbers on a field in the main colour).
    head: "serif" only when the brand's own type is a serif.
    """
    if look not in LOOKS:
        raise ValueError(f"look is one of {', '.join(LOOKS)}")
    p = Palette(palette)
    mast = f'<header class="mast"><b>{esc(brand)}</b><span>{esc(stamp)}</span></header>' if brand or stamp else ""
    top = f'{mast}<div class="top"><h1>{esc(headline)}</h1><p class="lede">{esc(lede)}</p></div>{kpis}'
    if look == "brand":
        top = f'<div class="field"><div class="in">{top}</div></div>\n<main>'
    else:
        top = f"<main>\n{top}"
    foot = f'<footer class="notes">{"".join(f"<p>{esc(n)}</p>" for n in notes)}</footer>' if notes else ""
    return (f'<!DOCTYPE html>\n<html lang="{esc(lang)}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
            f"<title>{esc(title)}</title>\n<style>\n{stylesheet(p, look, head)}\n</style>\n</head>\n<body data-look=\"{look}\">\n{top}\n"
            + "\n".join(body) + f"\n{foot}\n</main>\n</body>\n</html>\n")


def save(path: str, doc: str) -> str:
    with open(path, "w", encoding="utf-8") as f:
        f.write(doc)
    print(f"saved {path}: {len(doc.encode()) // 1024} KB, {len(_said)} warnings")
    return path
