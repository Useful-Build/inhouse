"""Check a one-file HTML page before you hand it over. No browser, no network.

    python3 check_page.py outputs/page.html [--expect expected.json]

expected.json holds numbers you worked out a second way, by the key the page gives them:
    {"fees": 8410.5, "sum(studios)": 8410.5, "last(running)": 8410.5, "count(classes)": 5, "classes[0]": 2960.0}

ERROR (exit 1): the page doesn't parse, loads from outside, shows a number that isn't its value or your working, or
has text that can't be read on its ground. On a pagekit page also: chart labels that clip or overlap, a number that
spills out of its box.
WARN: weak contrast, status colour on every row, a headline that names the page, chart colours that look alike. On a
pagekit page also: holes beside a taller neighbour, equal weight on every number, numbers with no comparison.

Layout is only measured on pages built with pagekit. A hand-written page can use scripts, pictures and CSS that can't
be laid out without a browser, and a wrong measurement is worse than none.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from sketch_page import Page  # noqa: E402  (also puts design-taste's scripts on the path)
from markup import Doc, contrast, hexed, hsv, over, parse_color  # noqa: E402
from palette import difference  # noqa: E402

LOADS = {"src", "srcset", "poster", "data", "action", "formaction", "background", "xlink:href"}
HOLE = 0.62     # a panel under this share of its neighbour's height leaves a visible hole (v2's judged holes: 0.44 to 0.61)


# ---------------------------------------------------------------- numbers
def numeric_text(s: str):
    """'€48.2k' -> (48.2, 1 decimal, 'k')."""
    t = re.sub(r"[\s,\u00a0\u2009]", "", s.strip().replace("−", "-"))
    m = re.search(r"(-?)\D*?(\d+(?:\.(\d+))?)([kKMB%])?", t)
    if not m:
        return None
    return float(m.group(2)) * (-1 if m.group(1) or t.startswith("-") else 1), len(m.group(3) or ""), m.group(4)


def honest(shown: str, value):
    """None when the shown text is a fair display of value, else what's wrong."""
    if value is None:
        return None if shown.strip() in ("—", "-", "No data") else f"shows {shown!r} for a missing value (use a hyphen)"
    p = numeric_text(shown)
    if p is None:
        return f"shows {shown!r}, which has no number"
    v, dec, suffix = p
    if suffix == "%":
        fair = any(abs(c - v) <= 0.5 * 10 ** -dec + 1e-9 for c in (value * 100, value)) or (shown.strip().startswith("<") and abs(value) < 0.01)
        return None if fair else f"shows {shown!r} but the value is {value}"
    if suffix:
        exact = abs(value) / {"k": 1e3, "K": 1e3, "M": 1e6, "B": 1e9}[suffix]
        if abs(v) - 1e-9 <= exact < abs(v) + 10 ** -dec + 1e-9:
            return None
        return f"shows {shown!r}, rounded up from {value}: compact values are cut, not rounded" if abs(v) > exact else f"shows {shown!r} but the value is {value}"
    return None if abs(abs(v) - abs(value)) <= 0.5 * 10 ** -dec + 1e-6 * max(1, abs(value)) else f"shows {shown!r} but the value is {value}"


def evaluate(expr: str, data: dict):
    m = re.fullmatch(r"(sum|last|first|max|min|count)\(([\w.-]+)\)", expr.strip())
    if m:
        vals = [v for v in data[m.group(2)] if v is not None]
        return {"sum": sum, "last": lambda v: v[-1], "first": lambda v: v[0], "max": max, "min": min, "count": len}[m.group(1)](vals)
    m = re.fullmatch(r"([\w.-]+)\[(\d+)\]", expr.strip())
    if m:
        return data[m.group(1)][int(m.group(2))]
    if len(data[expr.strip()]) != 1:
        raise ValueError(f"{expr} has {len(data[expr.strip()])} values: use sum(), last() or [i]")
    return data[expr.strip()][0]


# ---------------------------------------------------------------- the check
TOPIC = re.compile(r"\b(dashboard|report|overview|update|summary|review|performance|analysis|results|metrics)\b", re.I)


def _pictured(n, page) -> bool:
    """A price on a product card isn't a headline number: its card also holds a picture."""
    for _ in range(4):
        n = n.parent
        if n is None or page.boxes.get(n, (0, 0, 999, 0))[2] > 480:
            return False
        if any(k.tag in ("img", "svg") and "spark" not in k.classes and page.boxes.get(k, (0, 0, 0, 0))[3] > 90 for k in n.walk()):
            return True
    return False


def _behind(d, n) -> str:
    """The gradient or image right behind an element, so its ground has no single colour to measure. "" when it's flat."""
    while n is not None:
        css = d.css(n)
        if re.search(r"gradient\(|url\(", css.get("background", "") + css.get("background-image", "")):
            return css.get("background", "") + css.get("background-image", "")
        c = parse_color(css.get("background-color"))
        if c and c[3] >= 0.999:
            return ""
        n = n.parent
    return ""


def _status(c) -> bool:
    """Red, amber or green strong enough to read as a verdict. A navy ink is saturated too, and isn't one."""
    if not c:
        return False
    h, s, v = hsv(c)
    return s > .4 and v > .35 and (h < 50 or h > 340 or 80 < h < 175)


class Unlaid:
    """A hand-written page: its markup and styles, no layout."""

    def __init__(self, raw: str):
        self.doc, self.boxes, self.labels, self.spills, self.w = Doc(raw), {}, [], [], 1360


def check(raw: str, expect: dict | None = None) -> tuple:
    err, warn = [], []
    kit = bool(re.search(r"<body[^>]*\bdata-look=", raw))     # pagekit's mark: only its pages are laid out and measured
    page = Page(raw) if kit else Unlaid(raw)
    d = page.doc
    nodes = [n for n in d.nodes if not n.inside("head", "defs")]
    html = [n for n in nodes if n.tag != "svg" and not n.inside("svg")]
    css = " ".join([d.sheet.raw] + [n.attrs.get("style", "") for n in nodes])
    seen = [n for n in html if n.own_text()]

    # the file
    err += [f"HTML: {p}" for p in d.problems[:8]]
    if len(raw.encode()) > 5_000_000:
        err.append(f"{len(raw.encode()) / 1e6:.1f} MB: Inhouse keeps pages up to 5 MB. Make the pictures smaller")
    if not raw.lstrip().lower().startswith("<!doctype html"):
        err.append("the file must start with <!DOCTYPE html>")
    if not any(n.tag == "title" for n in d.nodes):
        err.append("no <title>")
    h1 = [n for n in html if n.tag == "h1"]
    if len(h1) > 1 or kit and not h1:
        warn.append(f"{len(h1)} <h1> elements: a page has one headline")
    for n in d.nodes:
        for k, v in n.attrs.items():
            v = v.strip()
            if (k in LOADS and not (k == "data" and n.tag != "object") or k == "href" and n.tag in ("link", "image", "use")) and v and not v.startswith(("data:", "#")):
                err.append(f'outside load: <{n.tag} {k}="{v[:80]}">')
            if k.startswith("on"):
                warn.append(f"<{n.tag} {k}=...>: put behaviour in one script, never in an attribute built from data")
        if n.tag in ("iframe", "object", "embed", "base"):
            err.append(f"<{n.tag}> isn't allowed in a page Inhouse shows")
        if n.tag == "a" and re.match(r"(https?:)?//", n.attrs.get("href", "")):
            warn.append(f"link to {n.attrs['href'][:80]}: only if the person, a search result or a team skill gave it")
    err += [f"outside load in CSS: {m.group(0)[:80]}" for m in re.finditer(r"@import|url\(\s*['\"]?(?!data:|#|['\"])([^)'\"]+)", css)]
    if any(re.search(r"\bfetch\s*\(|XMLHttpRequest|\bimport\s*\(|WebSocket|EventSource|sendBeacon", s) for s in d.scripts):
        err.append("a script reaches the network")
    if re.search(r"lorem ipsum|\bTODO\b|\bTBD\b|\[insert", raw, re.I):
        err.append("placeholder text left in the page")

    # can the text be read?
    low = {}
    for n in seen:
        c, g = parse_color(d.css(n).get("color")), d.ground(n)
        if c and re.search(r"\w", n.own_text()) and not _behind(d, n):    # a coloured dot or dash isn't text
            size, bold = d.size(n), d.css(n).get("font-weight", "400") in ("600", "700", "800", "900", "bold")
            got, need = contrast(over(c, g), g), 3 if size >= 24 or (size >= 18.6 and bold) else 4.5
            if got < need - 0.05:
                low.setdefault((hexed(over(c, g)), hexed(g), need), []).append(n.own_text()[:30])
    for (c, g, need), t in list(low.items())[:6]:
        got = contrast(parse_color(c), parse_color(g))
        # under 2.5:1 nobody reads it. Between that and the standard it may be a quiet state on purpose (sold out, disabled)
        (err if got < 2.5 else warn).append(f'{c} text on {g} is {got:.1f}:1, {"unreadable" if got < 2.5 else f"under the {need}:1 standard"} ("{t[0]}"{f" and {len(t) - 1} more" if len(t) > 1 else ""})')
    pictured = [n for n in seen if kit and n in page.boxes and "url(" in _behind(d, n)]
    if pictured:
        shot = page.draw(text=False)
        k = shot.width / page.w
        for n in pictured:
            x, y, w, h = page.boxes[n]
            c = parse_color(d.css(n).get("color"))
            area = shot.crop([round(v * k) for v in (x, y, min(x + w, page.w), y + h)]).resize((24, 8)) if w > 4 and h > 4 else None
            if c and area:
                got = sorted(contrast(c, (*(v / 255 for v in p), 1.0)) for p in area.getdata())[19]     # the worst tenth of the ground
                if got < (3 if d.size(n) >= 24 else 4.5):
                    err.append(f'"{n.words()[:36]}" on its picture drops to {got:.1f}:1: move it to a calmer part, or darken the picture itself')
    sizes = Counter(round(d.size(n), 1) for n in seen)
    if any(s < 11.5 for s in sizes):
        warn.append(f"text at {min(sizes):g}px: 12 is the floor")

    # charts: labels, access, colours
    charts = [n for n in nodes if n.tag == "svg" and n.attrs.get("aria-hidden") != "true"]
    if kit and any(n.attrs.get("role") != "img" or not n.attrs.get("aria-label", "").strip() for n in charts):
        err.append('an <svg> without role="img" and an aria-label (or aria-hidden="true" when it only repeats the text beside it)')
    boxes = {}
    for root, t, x, y, w, h, frame, _ in page.labels if kit else ():
        fx, fy, fw, fh = frame
        if x < fx - w * 0.08 - 4 and x < 0 or x + w * 1.08 > page.w + 2 or (x + w * 1.0 > fx + fw + 6 and "visible" not in d.css(root).get("overflow", "")) or x < fx - 6 and "visible" not in d.css(root).get("overflow", ""):
            err.append(f'chart label "{t[:30]}" runs out of its chart and is cut off')
        boxes.setdefault(root, []).append((t, x, y, w * 1.04, h * 0.8))
    for labs in boxes.values():
        hits = [(a[0], b[0]) for i, a in enumerate(labs) for b in labs[i + 1:]
                if min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]) > 2 and min(a[2] + a[4], b[2] + b[4]) - max(a[2], b[2]) > 2]
        if hits:
            err.append(f'{len(hits)} chart label(s) overlap: "{hits[0][0][:24]}" and "{hits[0][1][:24]}"')
    for node, used, room in page.spills if kit else ():
        if room < 40:       # hidden text for screen readers, and boxes the sketch can't size
            continue
        big = d.size(node) >= 24
        if big or used > room * 1.05:
            (err if big else warn).append(f'"{node.words()[:36]}" is {used:.0f}px wide in a {room:.0f}px box and spills out')
    marks = []
    for root in charts if kit else ():
        used = {hexed(c) for n in root.walk() if n.tag in ("rect", "path", "polyline", "circle", "polygon", "line") for k in ("fill", "stroke") for c in [parse_color(d.css(n).get(k))] if c and c[3] > .6 and hsv(c)[1] > .25}
        marks += [(a, b) for i, a in enumerate(sorted(used)) for b in sorted(used)[i + 1:]]
    for a, b in dict.fromkeys(marks):
        eye, blind = difference(a, b), min(difference(a, b, "protan"), difference(a, b, "deutan"))
        if 1 < eye < 9 or (eye >= 9 and blind < 5):
            warn.append(f"chart colours {a} and {b} look alike" + ("" if eye < 9 else " to a red-green colour-blind reader: add a label, sign or position"))
            break

    # empty space: rows where one block stops far above its neighbour, and blocks nothing fills
    for n, (x, y, w, h) in list(page.boxes.items()) if kit else ():
        if d.css(n).get("display") not in ("grid", "flex") or w < 600:
            continue
        rows = {}
        for k in n.elements():
            if k in page.boxes and page.boxes[k][2] > 180:
                rows.setdefault(round(page.boxes[k][1]), []).append((page.boxes[k][3], page.boxes[k][2], k))
        for r in rows.values():
            top = max(v[0] for v in r)
            for high, wide, k in r:
                if len(r) > 1 and top > 150 and high < top * HOLE and (top - high) * wide > 24000 and d.css(n).get("align-items", "") not in ("center", "baseline"):
                    what = next((q.words() for q in k.walk() if q.tag in ("h2", "h3", "h4") and q.words()), k.words())[:40]
                    warn.append(f'a hole: "{what}" fills {high / top:.0%} of its row ({(top - high) * wide / 1000:.0f}k px empty). Pair it with something its height, or make it a sentence')

    # the numbers: one leads, each has something beside it
    big = [n for n in html if n.own_text() and re.fullmatch(r"[−-]?[€$£]?\s?[\d.,]+\s?(%|k|M|x|days?|h)?", n.own_text().strip()) and d.size(n) >= 20 and not n.inside("table") and not _pictured(n, page)]
    if kit and len(big) >= 3 and len({round(d.size(n)) for n in big}) == 1:
        warn.append(f"{len(big)} headline numbers all the same size: make the one the headline is about larger")
    bare = []
    for n in big:
        near_ = " ".join(k.words() for k in n.parent.elements()) if n.parent else ""
        if not re.search(r"▲|▼|%|\bvs\b|\bwas\b|\bof\b|against|target|up |down |from|No change|New", near_.replace(n.words(), "", 1)):
            bare.append(n.words())
    if kit and len(big) >= 2 and len(bare) >= max(2, len(big) * 0.6):
        warn.append(f"numbers with nothing to compare them to ({', '.join(bare[:4])}): add last period, a target or a share")
    for t in (n for n in html if n.tag == "table"):
        rows = [r for r in t.walk() if r.tag == "tr" and any(c.tag == "td" for c in r.elements())]
        for i in range(max((len(r.elements()) for r in rows), default=0)):
            cells = [r.elements()[i] for r in rows if i < len(r.elements())]
            loud = [c for c in cells if any(q.own_text() and _status(parse_color(d.css(q).get("color"))) for q in c.walk())]
            if len(rows) >= 4 and len(loud) > len(cells) * 0.6:
                warn.append(f"every row of a table column is in a status colour ({loud[0].words()[:20]}): colour only the ones that need attention")
                break
    text = "\n".join(n.words() for n in seen)
    broken = re.findall(r"\bNaN\b|\bundefined\b|\bInfinity\b|[−-]0(?:\.0+)?%|\b1 (?:orders|items|units|customers|products|refunds|days|weeks)\b", text)
    if broken:
        err.append(f"broken numbers: {', '.join(sorted(set(broken))[:5])}")
    digits = len(re.findall(r"\d[\d,.]*", text))
    drawn = [n for n in nodes if n.tag in ("svg", "canvas") and "spark" not in n.classes and page.boxes.get(n, (0, 0, 0, 0))[2] > 150]
    if kit and digits > 25 and not drawn and not any(n.tag == "img" for n in nodes):
        warn.append("a page of numbers with no chart: draw the one comparison that matters")
    if h1 and digits > 25 and TOPIC.search(h1[0].words()) and len(h1[0].words().split()) < 9 and not re.search(r"\d", re.sub(r"20\d\d", "", h1[0].words())):
        warn.append(f'the headline names the page ("{h1[0].words()[:40]}") instead of answering')

    # shown = value = your working
    data = {}
    for n in nodes:
        k = n.attrs.get("data-key")
        if not k:
            continue
        if "data-value" in n.attrs:
            vals = [json.loads(n.attrs["data-value"])]
            wrong = honest(n.words(), vals[0])
            if wrong:
                err.append(f"{k}: {wrong}")
        else:
            vals = json.loads(n.attrs.get("data-values", "[]"))
        if k in data and data[k] != vals:
            err.append(f"{k}: appears twice with different numbers")
        data[k] = vals
    for expr, want in (expect or {}).items():
        try:
            got = evaluate(expr, data)
        except (KeyError, IndexError, ValueError) as e:
            err.append(f"expect {expr}: not on the page ({e}). Keys: {', '.join(sorted(data))}")
            continue
        if got is None or not math.isclose(got, want, rel_tol=1e-6, abs_tol=0.01):
            err.append(f"expect {expr}: the page has {got}, your working says {want}")
    if expect:
        print(f"{len(expect)} expected numbers checked against {len(data)} keys")
    elif data:
        warn.append("no --expect: the numbers were not checked against a second working")
    return list(dict.fromkeys(err)), list(dict.fromkeys(warn))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("page")
    ap.add_argument("--expect")
    a = ap.parse_args()
    with open(a.page, encoding="utf-8") as f:
        raw = f.read()
    want = None
    if a.expect:
        with open(a.expect, encoding="utf-8") as f:
            want = json.load(f)
    err, warn = check(raw, want)
    for e in err:
        print("ERROR", e)
    for w in warn:
        print("WARN ", w)
    print(f"page: {len(err)} errors, {len(warn)} warnings")
    sys.exit(1 if err else 0)


if __name__ == "__main__":
    main()
