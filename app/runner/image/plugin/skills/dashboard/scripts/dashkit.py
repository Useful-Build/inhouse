"""dashkit: build a one-file HTML dashboard with static inline SVG charts, in Inhouse's house style.

Every helper returns an HTML string; `page()` wraps them into the finished document. Charts are drawn here, in
Python, as SVG with CSS classes for colour, so the page needs no script, follows light and dark on its own, prints
cleanly and can be checked by check_dashboard.py. All text you pass is escaped, except arguments named `body`,
`html` or `delta`, which take markup from these helpers.

    import sys; sys.path.insert(0, "<skill folder>/scripts")
    import dashkit as dk

Written by Inhouse. Rules adapted with credit from the sources in the NOTICE file beside this skill.
"""
from __future__ import annotations

import html as _html
import json
import math

# ----------------------------------------------------------------------------------------------------------------------
# Tokens: (light, dark). Text tokens pass 4.5:1 and mark tokens 3:1 on --page in both modes (check_dashboard.py
# measures them); --pale is meant to recede (about 1.8:1) but still read.
TOKENS = {
    "page": ("#FFFFFF", "#0F1115"),
    "ink": ("#101828", "#ECEEF1"),
    "muted": ("#475467", "#A4ADBA"),
    "hair": ("rgb(16 24 40 / .12)", "rgb(236 238 241 / .14)"),
    "grid": ("rgb(16 24 40 / .08)", "rgb(236 238 241 / .09)"),
    "track": ("rgb(16 24 40 / .06)", "rgb(236 238 241 / .08)"),
    "band1": ("rgb(16 24 40 / .16)", "rgb(236 238 241 / .20)"),
    "band2": ("rgb(16 24 40 / .09)", "rgb(236 238 241 / .12)"),
    "band3": ("rgb(16 24 40 / .04)", "rgb(236 238 241 / .05)"),
    "accent": ("#0F766E", "#3FBFAD"),
    "prev": ("#7D8796", "#7F8997"),
    "pale": ("#B8C0CC", "#4A525F"),
    "good": ("#237A37", "#5CC97E"),
    "bad": ("#B42318", "#FF8B7E"),
    "warn": ("#A15C07", "#E9A23B"),
    "s2": ("#2F5FB3", "#7FA6EB"),
    "s3": ("#B4530F", "#F0955A"),
    "s4": ("#8A3A73", "#D88BC3"),
    "s5": ("#5B6B12", "#B5C95B"),
}
TONES = ("accent", "pale", "prev", "good", "bad", "warn", "ink", "muted", "s2", "s3", "s4", "s5")

CSS = """
:root{color-scheme:light dark;%(tokens)s
--sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--serif:"Iowan Old Style",Charter,"Sitka Text",Cambria,Georgia,serif}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:400 14px/1.5 var(--sans);font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
main{max-width:1360px;margin:0 auto;padding:24px 32px 64px}
.mast{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding-bottom:12px;border-bottom:1px solid var(--hair);color:var(--muted)}
.mast b{color:var(--ink);font-weight:600}
.head{padding:48px 0 40px;max-width:920px}
h1{font:500 40px/1.12 var(--serif);letter-spacing:-.012em;margin:0 0 16px;text-wrap:balance}
.lede{font-size:16px;color:var(--muted);margin:0;max-width:68ch}
.kpis{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));border-top:1px solid var(--ink);border-bottom:1px solid var(--hair);margin:0 0 48px}
.kpi{display:flex;flex-direction:column;padding:16px 24px 24px;border-left:1px solid var(--hair);min-width:0}
.kpi:first-child{border-left:0;padding-left:0}
.kpi-label{color:var(--muted)}
.kpi-value{font-size:32px;font-weight:600;line-height:1.2;letter-spacing:-.015em;margin:4px 0 4px}
.good{color:var(--good)}.bad{color:var(--bad)}.flat,.vs{color:var(--muted)}.warn-t{color:var(--warn)}
.spark{display:block;width:100%%;height:auto;margin-top:auto;padding-top:16px;overflow:visible}
.meter{display:block;width:100%%;height:8px;margin-top:16px}
.meter-note{color:var(--muted);margin-top:4px}
.findings{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:24px 32px;margin:0 0 48px}
.findings h2{grid-column:span 3;font-size:16px;font-weight:600;line-height:1.4;margin:0;padding-top:12px;border-top:1px solid var(--ink)}
.findings ol{grid-column:span 9;list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));gap:32px;counter-reset:f}
.findings li{font-size:16px;line-height:1.5;padding-top:12px;border-top:1px solid var(--hair);counter-increment:f}
.findings li::before{content:counter(f);display:block;color:var(--accent);font-weight:600;font-size:14px;margin-bottom:4px}
.findings strong{font-weight:600}
.row{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:48px 32px;margin:0 0 48px}
.panel{grid-column:span 12;min-width:0;border-top:1px solid var(--ink);padding-top:12px}
.span-3{grid-column:span 3}.span-4{grid-column:span 4}.span-5{grid-column:span 5}.span-6{grid-column:span 6}.span-7{grid-column:span 7}.span-8{grid-column:span 8}.span-9{grid-column:span 9}
.panel h2{font-size:16px;font-weight:600;line-height:1.4;margin:0;text-wrap:balance}
.sub{color:var(--muted);margin:4px 0 24px}
.panel-note{color:var(--muted);font-size:12px;margin:16px 0 0}
.empty{color:var(--muted);margin:0;padding:24px 0}
.chart>svg{display:block;width:100%%;height:auto;overflow:visible}
.ax{font-size:12px;fill:var(--muted)}
.dl{font-size:14px;font-weight:500}
.gl{stroke:var(--grid)}.base{stroke:var(--hair)}
.ln{fill:none;stroke-linejoin:round;stroke-linecap:round}
.ln-cur{stroke-width:2.5}.ln-prev{stroke-width:1.5;stroke-dasharray:4 4}.ln-part{stroke-dasharray:3 5}
.lead{stroke:var(--muted);stroke-width:1}
.hit{fill:transparent}.hit:hover{fill:var(--track)}
%(tones)s
.trk{fill:var(--track)}.b1{fill:var(--band1)}.b2{fill:var(--band2)}.b3{fill:var(--band3)}
.tick{stroke:var(--ink);stroke-width:2}
.ranked{list-style:none;margin:0;padding:0}
.ranked li{display:grid;grid-template-columns:minmax(0,1fr) auto 48px 88px;column-gap:16px;align-items:baseline;padding:8px 0 12px}
.ranked .val{font-weight:500;text-align:right}.ranked .shr,.ranked .chg{text-align:right}.ranked .shr{color:var(--muted)}
.ranked svg{grid-column:1/-1;display:block;width:100%%;height:4px;margin-top:8px}
.brs{display:grid;grid-template-columns:minmax(96px,auto) minmax(0,1fr) auto;column-gap:16px;row-gap:8px;align-items:center}
.brs .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.brs .nm small{display:block;color:var(--muted);font-size:12px}
.brs svg{display:block;width:100%%;height:24px}
.brs .v{text-align:right;white-space:nowrap}
.brs .v small{color:var(--muted);font-size:12px;margin-left:8px}
.brs-axis{grid-column:2;position:relative;height:16px;color:var(--muted);font-size:12px}
.brs-axis span{position:absolute;transform:translateX(-50%%)}
.brs-axis span:first-child{transform:none}
.key{display:flex;flex-wrap:wrap;gap:8px 24px;color:var(--muted);margin:0 0 16px}
.key i{display:inline-block;vertical-align:middle;width:16px;height:8px;margin-right:8px}
.key i.k-tick{width:2px;height:12px;background:var(--ink)}
.key i.k-dash{height:0;border-top:2px dashed var(--prev)}
table{width:100%%;border-collapse:collapse}
th{font-size:12px;font-weight:500;color:var(--muted);text-align:left;vertical-align:bottom;padding:8px 16px 8px 0;border-bottom:1px solid var(--ink)}
td{padding:8px 16px 8px 0;border-bottom:1px solid var(--hair)}
th:last-child,td:last-child{padding-right:0}
.n{text-align:right}
tbody tr:hover td{background:var(--track)}
tr.total td{font-weight:600;border-top:1px solid var(--ink);border-bottom:0}
.notes{color:var(--muted);font-size:12px;border-top:1px solid var(--hair);padding-top:16px;margin:0;max-width:110ch}
.notes p{margin:0 0 4px}
@media (max-width:960px){
main{padding:16px 16px 48px}
.row>.panel,.findings h2,.findings ol{grid-column:span 12}
.findings ol{grid-template-columns:1fr;gap:16px}
.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
.kpi,.kpi:first-child{border-left:0;padding:16px 16px 16px 0;border-top:1px solid var(--hair)}
.chart{overflow-x:auto}.chart>svg{min-width:560px}
h1{font-size:32px}}
@page{size:A4 landscape;margin:12mm}
@media print{
:root{color-scheme:light}
main{max-width:none;padding:0}
.panel,.kpi,.findings li,tr,.brs>*{break-inside:avoid}
.row,.kpis,.findings{break-inside:avoid-page}
.hit{display:none}
tbody tr:hover td{background:none}}
"""


def stylesheet(accent: str | None = None) -> str:
    """The page's CSS. accent: the brand's main colour (#RRGGBB), adjusted until it reads as text in both modes."""
    toks = dict(TOKENS)
    if accent:
        toks["accent"] = (fit_contrast(accent, TOKENS["page"][0], 4.5), fit_contrast(accent, TOKENS["page"][1], 4.5))
    decl = "".join(f"\n--{k}:light-dark({a},{b});" for k, (a, b) in toks.items())
    tones = "".join(f".f-{t}{{fill:var(--{t})}}.s-{t}{{stroke:var(--{t})}}.t-{t}{{fill:var(--{t})}}" for t in TONES)
    return (CSS % {"tokens": decl, "tones": tones}).strip()


# ----------------------------------------------------------------------------------------------------------------------
# Colour maths (WCAG 2.x), used to fit a brand accent.
def _rgb(hex_: str) -> tuple[float, float, float]:
    h = hex_.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]


def luminance(hex_: str) -> float:
    def ch(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(c) for c in _rgb(hex_))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: str, b: str) -> float:
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def fit_contrast(color: str, bg: str, target: float) -> str:
    """Mix color toward black (light bg) or white (dark bg) in small steps until it reaches target contrast on bg."""
    toward = (0.0, 0.0, 0.0) if luminance(bg) > 0.5 else (1.0, 1.0, 1.0)
    base = _rgb(color)
    for i in range(0, 101):
        t = i / 100
        mixed = "#" + "".join(f"{round((c + (o - c) * t) * 255):02X}" for c, o in zip(base, toward))
        if contrast(mixed, bg) >= target:
            return mixed
    return "#000000" if toward == (0.0, 0.0, 0.0) else "#FFFFFF"


# ----------------------------------------------------------------------------------------------------------------------
# Numbers people read. None or NaN shows as an em dash, never a fake 0. Compact values truncate, never round up.
def esc(s) -> str:
    return _html.escape("" if s is None else str(s), quote=True)


def _missing(v) -> bool:
    return v is None or (isinstance(v, float) and math.isnan(v))


def _minus(s: str) -> str:
    return s.replace("-", "−")


def num(v, decimals: int = 0, compact: bool = False) -> str:
    if _missing(v):
        return "—"
    if compact and abs(v) >= 1e4:
        for size, suffix in ((1e9, "B"), (1e6, "M"), (1e3, "k")):
            if abs(v) >= size:
                q = math.floor(abs(v) / size * 10) / 10  # truncate: 999,999 -> 999.9k
                s = (f"{q:.0f}" if q == int(q) else f"{q:.1f}") + suffix
                return ("−" if v < 0 else "") + s
    s = f"{abs(v):,.{decimals}f}"
    if float(s.replace(",", "")) == 0:
        return s
    return ("−" if v < 0 else "") + s


def money(v, decimals: int = 0, compact: bool = False, cur: str = "€") -> str:
    if _missing(v):
        return "—"
    s = num(abs(v), decimals, compact)
    return ("−" if v < 0 and s.strip("0.,") else "") + cur + s


def pct(frac, decimals: int = 1) -> str:
    """frac is a share (0.129 -> 12.9%). Tiny non-zero values show as <0.1%; never -0.0%."""
    if _missing(frac):
        return "—"
    if frac == 0:
        return "0%"
    floor = 10 ** -decimals / 100
    if abs(frac) < floor:
        return ("−" if frac < 0 else "") + f"<{10 ** -decimals:g}%"
    s = f"{abs(frac) * 100:.{decimals}f}%"
    return ("−" if frac < 0 else "") + s


def plural(n, word: str, words: str | None = None) -> str:
    return f"{num(n)} {word if n == 1 else (words or word + 's')}"


def delta(cur, prev, period: str, *, fmt=None, good: str = "up", kind: str = "pct", small_base: float = 5,
          short: bool = False) -> str:
    """The change line under a number, coloured by meaning, never by direction.

    period: the comparison's name ("Oct", "last week"). fmt: formats a value of this metric (shows the base).
    good: "up" when higher is better, "down" when lower is better (refunds, returns, cost), "neutral" (spend, sessions).
    kind: "pct" (relative change), "pts" (change of a rate in percentage points; cur and prev are fractions),
    "abs" (absolute change, formatted with fmt). A base under small_base shows the plain change, never a dramatic %.
    short: only the arrow and size, for table cells and ranked lists.
    """
    fmt = fmt or (lambda v: num(v))
    base = "" if short or prev is None or _missing(prev) else f" vs {fmt(prev)} in {period}"
    if _missing(cur):
        return '<span class="d flat">No data</span>'
    if prev is None or _missing(prev):
        return '<span class="d flat">New this period</span>'
    diff = cur - prev
    if kind == "pct" and abs(prev) < small_base:
        sign = "+" if diff > 0 else ("−" if diff < 0 else "±")
        if short:
            return f'<span class="d flat">was {esc(fmt(prev))}</span>'
        return f'<span class="d flat">{sign}{esc(fmt(abs(diff)))}, was {esc(fmt(prev))} in {esc(period)}</span>'
    if kind == "pct":
        size = abs(diff / prev)
        shown = f"{size * 100:.1f}%"
        zero = shown == "0.0%"
    elif kind == "pts":
        shown = f"{abs(diff) * 100:.1f} pts"
        zero = shown.startswith("0.0 ")
    else:
        shown = fmt(abs(diff))
        zero = diff == 0
    if zero:
        return f'<span class="d flat">No change</span><span class="vs">{esc(base)}</span>'
    arrow = "▲" if diff > 0 else "▼"
    cls = "flat" if good == "neutral" else ("good" if (diff > 0) == (good == "up") else "bad")
    return f'<span class="d {cls}">{arrow} {esc(shown)}</span><span class="vs">{esc(base)}</span>'


# ----------------------------------------------------------------------------------------------------------------------
# Page frame
def page(*, title: str, headline: str, lede: str, body: list[str], brand: str = "", stamp: str = "",
         notes: list[str] = (), accent: str | None = None, lang: str = "en") -> str:
    """The whole document. headline: the one-sentence answer (the page's h1). lede: source, period, what amounts mean."""
    mast = (f'<header class="mast"><b>{esc(brand)}</b><span>{esc(stamp)}</span></header>' if brand or stamp else "")
    foot = ("<footer class=\"notes\">" + "".join(f"<p>{esc(n)}</p>" for n in notes) + "</footer>") if notes else ""
    return (
        f'<!DOCTYPE html>\n<html lang="{esc(lang)}">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{esc(title)}</title>\n<style>\n{stylesheet(accent)}\n</style>\n</head>\n<body>\n<main>\n"
        f'{mast}\n<div class="head"><h1>{esc(headline)}</h1><p class="lede">{esc(lede)}</p></div>\n'
        + "\n".join(body) + f"\n{foot}\n</main>\n</body>\n</html>\n"
    )


def findings(items: list[tuple[str, str]], title: str = "What stands out") -> str:
    """2 to 4 findings: (the claim in a few words, one sentence of evidence with the numbers)."""
    lis = "".join(f"<li><strong>{esc(a)}</strong> {esc(b)}</li>" for a, b in items)
    return f'<section class="findings"><h2>{esc(title)}</h2><ol style="--n:{len(items)}">{lis}</ol></section>'


def kpi_row(tiles: list[str]) -> str:
    return f'<section class="kpis" style="--n:{len(tiles)}">' + "".join(tiles) + "</section>"


def kpi(label: str, shown: str, *, key: str | None = None, value=None, delta: str = "", context: str = "",
        spark: str = "", meter_html: str = "", help: str = "") -> str:
    """One KPI tile. shown: the formatted number; value: the exact number (checked against shown and --expect).
    delta: from delta(). context: a muted line instead of a delta when there's no earlier period ("of 10 products").
    spark: from sparkline() (same window on every tile). meter_html: from meter(). help: a definition, on hover."""
    if context:
        delta = (delta + " " if delta else "") + f'<span class="vs">{esc(context)}</span>'
    data = f' data-key="{esc(key)}" data-value="{esc(json.dumps(value))}"' if key else ""
    tip = f' title="{esc(help)}"' if help else ""
    return (f'<div class="kpi"{tip}><div class="kpi-label">{esc(label)}</div>'
            f'<div class="kpi-value"{data}>{esc(shown)}</div><div class="kpi-delta">{delta}</div>{spark}{meter_html}</div>')


def row(*panels: str) -> str:
    return '<div class="row">' + "".join(panels) + "</div>"


def panel(title: str, sub: str, body: str, *, span: int = 12, note: str = "") -> str:
    """A chart or table section. title: the finding ("Email grew 12%, organic search fell"). sub: unit and period."""
    n = f'<p class="panel-note">{esc(note)}</p>' if note else ""
    return (f'<section class="panel span-{int(span)}"><h2>{esc(title)}</h2><p class="sub">{esc(sub)}</p>'
            f"{body}{n}</section>")


def empty(text: str) -> str:
    """For a chart with nothing to show: "No refunds in this period". Never an empty chart or a lone 0."""
    return f'<p class="empty">{esc(text)}</p>'


def key_line(items: list[tuple[str, str]]) -> str:
    """A small key when direct labels can't be used: [(tone or 'tick' or 'dash', label)]."""
    out = []
    for tone, label in items:
        cls = {"tick": "k-tick", "dash": "k-dash"}.get(tone)
        swatch = f'<i class="{cls}"></i>' if cls else f'<i style="background:var(--{esc(tone)})"></i>'
        out.append(f"<span>{swatch}{esc(label)}</span>")
    return '<p class="key">' + "".join(out) + "</p>"


def _data(key, values) -> str:
    if not key:
        return ""
    vals = [None if _missing(v) else v for v in values]
    return f' data-key="{esc(key)}" data-values="{esc(json.dumps(vals))}"'


# ----------------------------------------------------------------------------------------------------------------------
# Charts
def nice_ticks(vmax: float, n: int = 4) -> list[float]:
    if vmax <= 0:
        return [0.0, 1.0]
    raw = vmax / n
    p = 10 ** math.floor(math.log10(raw))
    step = p
    for m in (1, 2, 2.5, 5, 10):
        step = m * p
        if step * n >= vmax - 1e-9:
            break
    k = math.ceil(vmax / step - 1e-9)
    return [round(step * i, 10) for i in range(k + 1)]


def _r(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".")


def _path(points) -> list[str]:
    """Polyline point strings, split where a value is missing."""
    segs, cur = [], []
    for p in points:
        if p is None:
            if len(cur) > 1:
                segs.append(" ".join(cur))
            cur = []
        else:
            cur.append(f"{_r(p[0])},{_r(p[1])}")
    if len(cur) > 1:
        segs.append(" ".join(cur))
    return segs


def trend(labels: list[str], cur: list, *, prev: list | None = None, fmt=num, axis_fmt=None,
          cur_name: str = "", prev_name: str = "", partial_from: int | None = None, notes: list = (),
          key: str | None = None, aria: str | None = None, tips: list[str] | None = None, tone: str = "accent",
          width: int = 808, height: int = 300, tick_every: int | None = None) -> str:
    """The main trend: the current period as a solid line, the previous one as a grey dashed line on the same x.

    labels: x labels (dates as "Nov 3"). cur/prev: values (None for a gap; prev may be longer than cur).
    partial_from: index from which cur is unfinished (drawn dashed, never read as a drop).
    notes: [(index, "Black Friday")] short annotations. tips: hover text per x (default: label, both values).
    Bars and the y axis start at zero. Names are written at the line ends instead of a legend.
    """
    axis_fmt = axis_fmt or fmt
    n = len(labels)
    vals = [v for v in list(cur) + list(prev or []) if not _missing(v)]
    ticks = nice_ticks(max(vals) if vals else 1)
    top = ticks[-1]
    lab_w = max(len(axis_fmt(t)) for t in ticks) * 7 + 12
    right = 128 if (cur_name or prev_name) else 16
    l, r, t, b = lab_w, right, 24, 32
    iw, ih = width - l - r, height - t - b

    def x(i):
        return l + (i * iw / (n - 1) if n > 1 else iw / 2)

    def y(v):
        return t + ih - v / top * ih

    o = []
    for tv in ticks:
        o.append(f'<line class="{"base" if tv == 0 else "gl"}" x1="{l}" x2="{width - r}" y1="{_r(y(tv))}" y2="{_r(y(tv))}"/>')
        o.append(f'<text class="ax" x="{l - 8}" y="{_r(y(tv) + 4)}" text-anchor="end">{esc(axis_fmt(tv))}</text>')
    every = tick_every or max(1, math.ceil(n / 8))
    for i in range(0, n, every):
        anchor = "start" if i == 0 else "middle"
        o.append(f'<text class="ax" x="{_r(x(i))}" y="{height - 8}" text-anchor="{anchor}">{esc(labels[i])}</text>')
    # hover bands with tooltips, under the lines
    for i in range(n):
        x0 = l if i == 0 else (x(i - 1) + x(i)) / 2
        x1 = width - r if i == n - 1 else (x(i) + x(i + 1)) / 2
        if tips:
            tip = tips[i]
        else:
            parts = [f"{labels[i]}"]
            if i < len(cur) and not _missing(cur[i]):
                parts.append(f"{cur_name or 'Value'}: {fmt(cur[i])}")
            if prev and i < len(prev) and not _missing(prev[i]):
                parts.append(f"{prev_name or 'Before'}: {fmt(prev[i])}")
            tip = "\n".join(parts)
        o.append(f'<rect class="hit" x="{_r(x0)}" y="{t}" width="{_r(x1 - x0)}" height="{ih}"><title>{esc(tip)}</title></rect>')
    ends = []
    if prev:
        for seg in _path([(x(i), y(v)) if not _missing(v) else None for i, v in enumerate(prev)]):
            o.append(f'<polyline class="ln ln-prev s-prev" points="{seg}"/>')
        li = max(i for i, v in enumerate(prev) if not _missing(v))
        o.append(f'<circle class="f-prev" cx="{_r(x(li))}" cy="{_r(y(prev[li]))}" r="3"/>')
        if prev_name:
            ends.append([y(prev[li]), x(li), f"{prev_name} {fmt(prev[li])}", "muted"])
    cut = len(cur) if partial_from is None else partial_from
    solid = [(x(i), y(v)) if not _missing(v) else None for i, v in enumerate(cur[:cut])]
    for seg in _path(solid):
        o.append(f'<polyline class="ln ln-cur s-{tone}" points="{seg}"/>')
    if partial_from is not None and partial_from < len(cur):
        start = max(0, partial_from - 1)
        dashed = [(x(i), y(v)) if not _missing(v) else None for i, v in enumerate(cur) if i >= start]
        for seg in _path(dashed):
            o.append(f'<polyline class="ln ln-cur ln-part s-{tone}" points="{seg}"/>')
    ci = max(i for i, v in enumerate(cur) if not _missing(v))
    o.append(f'<circle class="f-{tone}" cx="{_r(x(ci))}" cy="{_r(y(cur[ci]))}" r="4"/>')
    if cur_name:
        ends.append([y(cur[ci]), x(ci), f"{cur_name} {fmt(cur[ci])}", tone])
    ends.sort(key=lambda e: e[0])
    for a, bb in zip(ends, ends[1:]):  # keep end labels 18 px apart
        if bb[0] - a[0] < 18:
            mid = (a[0] + bb[0]) / 2
            a[0], bb[0] = mid - 9, mid + 9
    for ey, ex, text, tn in ends:
        o.append(f'<text class="dl t-{tn}" x="{_r(ex + 10)}" y="{_r(ey + 5)}">{esc(text)}</text>')
    for i, text in notes:
        px, py = x(i), y(cur[i])
        ty = py - 40 if py - 40 > t + 8 else py + 48
        anchor = "end" if px > l + iw * 0.8 else "middle"
        o.append(f'<line class="lead" x1="{_r(px)}" x2="{_r(px)}" y1="{_r(ty + 6)}" y2="{_r(py - 8 if ty < py else py + 8)}"/>')
        o.append(f'<text class="ax" x="{_r(px)}" y="{_r(ty)}" text-anchor="{anchor}">{esc(text)}</text>')
    if aria is None:
        cv = [(i, v) for i, v in enumerate(cur) if not _missing(v)]
        hi = max(cv, key=lambda p: p[1])
        aria = (f"{cur_name or 'Line'} from {fmt(cv[0][1])} on {labels[cv[0][0]]} to {fmt(cv[-1][1])} on "
                f"{labels[cv[-1][0]]}, highest {fmt(hi[1])} on {labels[hi[0]]}.")
        if prev:
            pv = [(i, v) for i, v in enumerate(prev) if not _missing(v)]
            aria += f" {prev_name or 'Previous period'} ended at {fmt(pv[-1][1])} on {labels[pv[-1][0]]}."
    return (f'<div class="chart"><svg viewBox="0 0 {width} {height}" role="img" aria-label="{esc(aria)}"'
            f'{_data(key, cur)}>' + "".join(o) + "</svg></div>")


def sparkline(values: list, *, aria: str, split: int | None = None, partial_from: int | None = None,
              tone: str = "accent", width: int = 240, height: int = 40) -> str:
    """A small line under a KPI: no axes, a dot on the last point. split: index where the current period starts
    (the part before it is drawn pale). Use only with 6 or more points and the same window on every tile."""
    pts = [v for v in values if not _missing(v)]
    lo, hi = min(pts), max(pts)
    span = (hi - lo) or 1
    n = len(values)

    def xy(i, v):
        return (2 + i * (width - 6) / max(1, n - 1), 3 + (height - 6) * (1 - (v - lo) / span))

    cut = split if split is not None else 0
    o = []
    if cut > 0:
        for seg in _path([xy(i, v) if not _missing(v) else None for i, v in enumerate(values[:cut + 1])]):
            o.append(f'<polyline class="ln s-pale" stroke-width="1.5" points="{seg}"/>')
    end = partial_from if partial_from is not None else n
    for seg in _path([xy(i, v) if not _missing(v) and cut <= i < end else None for i, v in enumerate(values)]):
        o.append(f'<polyline class="ln s-{tone}" stroke-width="2" points="{seg}"/>')
    if partial_from is not None:
        for seg in _path([xy(i, v) if not _missing(v) and i >= partial_from - 1 else None for i, v in enumerate(values)]):
            o.append(f'<polyline class="ln ln-part s-{tone}" stroke-width="2" points="{seg}"/>')
    li = max(i for i, v in enumerate(values) if not _missing(v))
    lx, ly = xy(li, values[li])
    o.append(f'<circle class="f-{tone}" cx="{_r(lx)}" cy="{_r(ly)}" r="3"/>')
    return (f'<svg class="spark" viewBox="0 0 {width} {height}" role="img" aria-label="{esc(aria)}">'
            f"<title>{esc(aria)}</title>" + "".join(o) + "</svg>")


def meter(value: float, target: float, note: str, *, tone: str = "accent") -> str:
    """Progress to a target inside a KPI tile: a thin bar with a tick at the target. Never a gauge."""
    top = max(value, target) * 1.1 or 1
    w, tx = value / top * 100, target / top * 100
    return (f'<svg class="meter" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="{esc(note)}">'
            f'<title>{esc(note)}</title><rect class="trk" width="100" height="8"/>'
            f'<rect class="f-{tone}" y="2" height="4" width="{_r(w)}"/>'
            f'<line class="tick" x1="{_r(tx)}" x2="{_r(tx)}" y1="0" y2="8" vector-effect="non-scaling-stroke"/></svg>'
            f'<div class="meter-note">{esc(note)}</div>')


def ranked(rows: list[dict], *, total: float | None = None, key: str | None = None, show_share: bool = True,
           highlight: str | None = None, tone: str = "accent") -> str:
    """A ranked list for top-N comparisons: name, value, share and change, with a thin share bar under each row.

    rows: [{"name", "value", "shown", "delta" (optional, from delta() or ""), "tip" (optional)}], sorted here.
    highlight: one name drawn in tone, the rest pale; without it every bar is in tone (they're thin).
    """
    rows = sorted(rows, key=lambda r: -r["value"])
    total = total if total is not None else sum(r["value"] for r in rows)
    out = []
    for r_ in rows:
        share = r_["value"] / total if total else 0
        t = tone if highlight in (None, r_["name"]) else "pale"
        tip = r_.get("tip") or f'{r_["name"]}: {r_["shown"]}, {pct(share)} of the total'
        shr = f'<span class="shr">{esc(pct(share, 0) if share >= 0.01 else pct(share))}</span>' if show_share else "<span></span>"
        out.append(f'<li title="{esc(tip)}"><span class="nm">{esc(r_["name"])}</span><span class="val">{esc(r_["shown"])}</span>'
                   f'{shr}<span class="chg">{r_.get("delta", "")}</span>'
                   f'<svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="trk" width="100" height="4"/>'
                   f'<rect class="f-{t}" width="{_r(share * 100)}" height="4"/></svg></li>')
    return f'<ol class="ranked"{_data(key, [r_["value"] for r_ in rows])}>' + "".join(out) + "</ol>"


def bars(rows: list[dict], *, key: str | None = None, aria: str, highlight: str | None = None, sort: bool = True,
         tone: str = "accent", x_max: float | None = None, axis: list[float] | None = None, axis_fmt=None) -> str:
    """Horizontal bars, sorted largest first, values written at the right. Optional "prev" per row draws a tick
    at the earlier value (bar = now, tick = before). highlight: one name in tone, the rest in the pale tone.

    rows: [{"name", "value", "shown", "prev" (optional), "sub" (optional small line), "tip", "tone", "note"}].
    """
    rows = sorted(rows, key=lambda r: -r["value"]) if sort else list(rows)
    top = x_max or max(max(r["value"], r.get("prev") or 0) for r in rows) or 1
    out = []
    for r_ in rows:
        t = r_.get("tone") or (tone if highlight in (None, r_["name"]) else "pale")
        w = min(r_["value"], top) / top * 100
        tick = ""
        if r_.get("prev") is not None:
            px = min(r_["prev"], top) / top * 100
            tick = f'<line class="tick" x1="{_r(px)}" x2="{_r(px)}" y1="2" y2="22" vector-effect="non-scaling-stroke"/>'
        sub = f'<small>{esc(r_["sub"])}</small>' if r_.get("sub") else ""
        note = f'<small>{esc(r_["note"])}</small>' if r_.get("note") else ""
        tip = esc(r_.get("tip") or f'{r_["name"]}: {r_["shown"]}')
        out.append(f'<span class="nm" title="{tip}">{esc(r_["name"])}{sub}</span>'
                   f'<svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">'
                   f'<rect class="f-{t}" y="5" height="14" width="{_r(w)}"><title>{tip}</title></rect>{tick}</svg>'
                   f'<span class="v" title="{tip}">{esc(r_["shown"])}{note}</span>')
    if axis:
        f = axis_fmt or num
        out.append('<div class="brs-axis">' + "".join(
            f'<span style="left:{_r(a / top * 100)}%">{esc(f(a))}</span>' for a in axis) + "</div>")
    return (f'<div class="chart brs" role="img" aria-label="{esc(aria)}"{_data(key, [r_["value"] for r_ in rows])}>'
            + "".join(out) + "</div>")


def bullets(rows: list[dict], *, x_max: float, aria: str, key: str | None = None, axis: list[float] | None = None,
            axis_fmt=None) -> str:
    """Bullet graphs: a dark bar (the measure) a third of the row's height over grey bands, and a tick at the target.

    rows: [{"name", "value", "shown", "target", "bands": [(start, end, 1|2|3)], "tone", "sub", "note", "tip"}].
    Band 1 is the darkest grey: give it to the zone that needs attention. Values past x_max are drawn to the edge.
    """
    out = []
    for r_ in rows:
        bands = "".join(f'<rect class="b{lvl}" x="{_r(min(a, x_max) / x_max * 100)}" width="{_r((min(b_, x_max) - min(a, x_max)) / x_max * 100)}" height="24"/>'
                        for a, b_, lvl in r_.get("bands", []))
        w = min(r_["value"], x_max) / x_max * 100
        tick = ""
        if r_.get("target") is not None:
            tx = min(r_["target"], x_max) / x_max * 100
            tick = f'<line class="tick" x1="{_r(tx)}" x2="{_r(tx)}" y1="3" y2="21" vector-effect="non-scaling-stroke"/>'
        tip = esc(r_.get("tip") or f'{r_["name"]}: {r_["shown"]}')
        sub = f'<small>{esc(r_["sub"])}</small>' if r_.get("sub") else ""
        note = f'<small>{esc(r_["note"])}</small>' if r_.get("note") else ""
        out.append(f'<span class="nm" title="{tip}">{esc(r_["name"])}{sub}</span>'
                   f'<svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">{bands}'
                   f'<rect class="f-{r_.get("tone", "ink")}" y="8" height="8" width="{_r(w)}"><title>{tip}</title></rect>{tick}</svg>'
                   f'<span class="v" title="{tip}">{esc(r_["shown"])}{note}</span>')
    if axis:
        f = axis_fmt or num
        out.append('<div class="brs-axis">' + "".join(
            f'<span style="left:{_r(a / x_max * 100)}%">{esc(f(a))}</span>' for a in axis) + "</div>")
    return (f'<div class="chart brs" role="img" aria-label="{esc(aria)}"{_data(key, [r_["value"] for r_ in rows])}>'
            + "".join(out) + "</div>")


def table(head: list[str], rows: list[list], *, numeric: list[bool], total: list | None = None,
          key: str | None = None, values: list | None = None) -> str:
    """A detail table: numbers right-aligned, at most about 15 rows. A cell is text, or (html, True) for markup
    from delta(). key/values: the numbers of one column, for check_dashboard.py."""
    def cell(c, i, tag="td"):
        cls = ' class="n"' if numeric[i] else ""
        body = c[0] if isinstance(c, tuple) and c[1] is True else esc(c)
        return f"<{tag}{cls}>{body}</{tag}>"
    h = "<thead><tr>" + "".join(cell(c, i, "th") for i, c in enumerate(head)) + "</tr></thead>"
    b = "<tbody>" + "".join("<tr>" + "".join(cell(c, i) for i, c in enumerate(r_)) + "</tr>" for r_ in rows)
    if total:
        b += '<tr class="total">' + "".join(cell(c, i) for i, c in enumerate(total)) + "</tr>"
    data = _data(key, values) if key else ""
    return f"<table{data}>{h}{b}</tbody></table>"


def save(path: str, doc: str) -> str:
    with open(path, "w", encoding="utf-8") as f:
        f.write(doc)
    return path
