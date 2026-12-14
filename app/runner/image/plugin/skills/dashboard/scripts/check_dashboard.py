"""Check a one-file HTML dashboard before you hand it over. Deterministic: no browser, no network.

    python3 check_dashboard.py outputs/page.html [--expect expected.json]

expected.json maps a check to the number you worked out separately in pandas, for example
    {"revenue_nov": 23654.95, "sum(channels)": 23654.95, "last(running)": 23654.95, "count(products)": 8,
     "products[0]": 6696.0}
where a name is a data-key the dashkit helpers wrote (kpi, trend, ranked, bars, bullets, table). Forms: name,
name[i], sum(name), last(name), first(name), max(name), min(name), count(name).

ERROR lines must be fixed (exit code 1). WARN lines are the house's design rules: fix them unless you have a reason.
Written by Inhouse; the tells list follows the sources named in the NOTICE file beside this skill.
"""
from __future__ import annotations

import argparse
import colorsys
import json
import math
import re
import sys
from html.parser import HTMLParser

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
SVG_SELF = {"rect", "line", "circle", "polyline", "polygon", "path", "ellipse", "stop", "use"}
TEXT_TOKENS = ["ink", "muted", "accent", "good", "bad", "warn"]
MARK_TOKENS = ["accent", "prev", "good", "bad", "warn", "s2", "s3", "s4", "s5"]
SURFACES = ["page", "card", "surface"]
LOADING_ATTRS = {"src", "srcset", "poster", "data", "action", "formaction", "background", "xlink:href"}


class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, dict]] = []
        self.errors: list[str] = []
        self.elements: list[tuple[str, dict, list[str]]] = []  # tag, attrs, ancestor classes
        self.texts: list[tuple[str, list[str]]] = []  # text, open tags
        self.style = ""
        self.scripts: list[str] = []
        self.svg_titles: dict[int, int] = {}
        self.svgs: list[dict] = []
        self.data_text: dict[int, str] = {}

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        classes = [c for _, at in self.stack for c in at.get("class", "").split()]
        self.elements.append((tag, a, classes))
        if tag == "svg":
            a["_titles"] = 0
            self.svgs.append(a)
        if tag == "title" and any(t == "svg" for t, _ in self.stack):
            for t, at in reversed(self.stack):
                if t == "svg":
                    at["_titles"] = at.get("_titles", 0) + 1
                    break
        if tag in VOID:
            return
        self.stack.append((tag, a))
        if "data-value" in a:
            a["_text"] = ""

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID and self.stack and self.stack[-1][0] == tag:
            self.stack.pop()

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if not self.stack:
            self.errors.append(f"closing </{tag}> with nothing open")
            return
        if self.stack[-1][0] != tag:
            open_tags = [t for t, _ in self.stack]
            if tag in open_tags:
                while self.stack and self.stack[-1][0] != tag:
                    t, _ = self.stack.pop()
                    if t not in ("p", "li", "td", "th", "tr", "option"):
                        self.errors.append(f"<{t}> is not closed before </{tag}>")
                self.stack.pop()
            else:
                self.errors.append(f"stray </{tag}>")
            return
        self.stack.pop()

    def handle_data(self, data):
        tags = [t for t, _ in self.stack]
        if tags and tags[-1] == "style":
            self.style += data
            return
        if tags and tags[-1] == "script":
            self.scripts.append(data)
            return
        for _, at in self.stack:
            if "_text" in at:
                at["_text"] += data
        if data.strip():
            self.texts.append((data, tags))


# ----------------------------------------------------------------------------------------------------------------------
def parse_color(s: str, bg: tuple | None = None):
    """'#RGB', '#RRGGBB', 'rgb(r g b / a)' or 'rgb(r,g,b)' -> (r, g, b) in 0..1, alpha composited over bg."""
    s = s.strip()
    m = re.fullmatch(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})", s)
    if m:
        h = m.group(1)
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        rgb = tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
        alpha = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
    else:
        m = re.fullmatch(r"rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[/,]\s*([\d.]+%?))?\s*\)", s)
        if not m:
            return None
        rgb = tuple(float(m.group(i)) / 255 for i in (1, 2, 3))
        al = m.group(4)
        alpha = 1.0 if al is None else (float(al[:-1]) / 100 if al.endswith("%") else float(al))
    if alpha < 1 and bg is not None:
        rgb = tuple(c * alpha + b * (1 - alpha) for c, b in zip(rgb, bg))
    return rgb


def lum(rgb) -> float:
    def ch(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def ratio(a, b) -> float:
    la, lb = sorted((lum(a), lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def split_top(s: str) -> list[str]:
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [x.strip() for x in out]


def tokens(css: str) -> dict[str, tuple[str, str]]:
    """Custom properties from :root blocks: light-dark(a, b), or a plain value, with a dark :root override."""
    light: dict[str, str] = {}
    dark: dict[str, str] = {}
    for m in re.finditer(r"(@media[^{]*prefers-color-scheme:\s*dark[^{]*\{)?\s*:root\s*\{([^}]*)\}", css):
        target = dark if m.group(1) else light
        for name, val in re.findall(r"--([\w-]+)\s*:\s*([^;]+)", m.group(2)):
            val = val.strip()
            ld = re.fullmatch(r"light-dark\((.*)\)", val)
            if ld:
                a, b = split_top(ld.group(1))
                light[name], dark[name] = a, b
            else:
                target[name] = val
    out = {}
    for k, v in light.items():
        out[k] = (v, dark.get(k, v))
    return out


def resolve(val: str, toks: dict, mode: int, depth=0) -> str:
    m = re.fullmatch(r"var\(--([\w-]+)\)", val.strip())
    if m and depth < 5 and m.group(1) in toks:
        return resolve(toks[m.group(1)][mode], toks, mode, depth + 1)
    return val


# ----------------------------------------------------------------------------------------------------------------------
def numeric_text(s: str):
    """'€23,655' -> (23655.0, decimals 0, compact None); '€48.2k' -> (48.2, 1, 'k'); '12.5%' -> (12.5, 1, '%')."""
    t = s.strip().replace("−", "-").replace(" ", "").replace(" ", "").replace(",", "")
    m = re.search(r"(-?)\D*?(\d+(?:\.(\d+))?)\s*([kKMB%])?", t)
    if not m:
        return None
    v = float(m.group(2)) * (-1 if m.group(1) or t.startswith("-") else 1)
    return v, len(m.group(3) or ""), m.group(4)


def honest(shown: str, value) -> str | None:
    """None if the shown text is an honest display of value, else the problem."""
    if value is None:
        return None if shown.strip() in ("—", "-", "No data") else f"shows {shown!r} for a missing value (use —)"
    p = numeric_text(shown)
    if p is None:
        return f"shows {shown!r}, which has no number"
    v, dec, suffix = p
    if suffix == "%":
        cands = [value * 100, value]
        if any(abs(c - v) <= 0.5 * 10 ** -dec + 1e-9 for c in cands) or (shown.strip().startswith("<") and abs(value) < 0.01):
            return None
        return f"shows {shown!r} but the value is {value}"
    if suffix in ("k", "K", "M", "B"):
        size = {"k": 1e3, "K": 1e3, "M": 1e6, "B": 1e9}[suffix]
        exact = abs(value) / size
        step = 10 ** -dec
        if abs(v) - 1e-9 <= exact < abs(v) + step + 1e-9:
            return None
        if abs(v) > exact:
            return f"shows {shown!r}, rounded up from {value} (compact values truncate: {value:,.0f} is not {shown})"
        return f"shows {shown!r} but the value is {value}"
    if abs(abs(v) - abs(value)) <= 0.5 * 10 ** -dec + 1e-6 * max(1, abs(value)):
        return None
    return f"shows {shown!r} but the value is {value}"


def evaluate(expr: str, data: dict[str, list]):
    m = re.fullmatch(r"(sum|last|first|max|min|count)\(([\w.-]+)\)", expr.strip())
    if m:
        fn, name = m.groups()
        vals = data.get(name)
        if vals is None:
            raise KeyError(name)
        nums = [v for v in vals if v is not None]
        return {"sum": lambda: sum(nums), "last": lambda: nums[-1], "first": lambda: nums[0], "max": lambda: max(nums),
                "min": lambda: min(nums), "count": lambda: len(vals)}[fn]()
    m = re.fullmatch(r"([\w.-]+)\[(\d+)\]", expr.strip())
    if m:
        return data[m.group(1)][int(m.group(2))]
    vals = data[expr.strip()]
    if len(vals) != 1:
        raise ValueError(f"{expr} has {len(vals)} values: use sum(), last() or [i]")
    return vals[0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("page")
    ap.add_argument("--expect", help="JSON file: {check: number} from your own pandas working")
    args = ap.parse_args()
    raw = open(args.page, encoding="utf-8").read()
    errors: list[str] = []
    warns: list[str] = []

    p = Page()
    p.feed(raw)
    p.close()
    errors += [f"HTML: {e}" for e in p.errors[:10]]
    unclosed = [t for t, _ in p.stack if t not in ("html", "body", "p", "li")]
    if unclosed:
        errors.append(f"HTML: never closed: {', '.join('<' + t + '>' for t in unclosed[:5])}")
    if not raw.lstrip().lower().startswith("<!doctype html"):
        errors.append("the file must start with <!DOCTYPE html>")
    tags = [e[0] for e in p.elements]
    if "title" not in tags:
        errors.append("no <title>")
    if tags.count("h1") != 1:
        warns.append(f"{tags.count('h1')} <h1> elements: the page has one headline")

    # Outside loads and links
    styles_inline = " ".join(a.get("style", "") for _, a, _ in p.elements)
    css_all = p.style + " " + styles_inline
    for tag, a, _ in p.elements:
        for k, v in a.items():
            if k.startswith("_"):
                continue
            v = v.strip()
            if k in LOADING_ATTRS or (k == "href" and tag in ("link", "image", "use")):
                if v and not v.startswith(("data:", "#")):
                    errors.append(f"outside load: <{tag} {k}=\"{v[:80]}\">")
            if k == "href" and tag == "a" and re.match(r"(https?:)?//", v):
                warns.append(f"link to {v[:80]}: keep it only if the person, a search result or a team skill gave it")
        if tag in ("iframe", "object", "embed", "base"):
            errors.append(f"<{tag}> is not allowed in a dashboard")
    for m in re.finditer(r"@import|url\(\s*['\"]?(?!data:|#)([^)'\"]*)", css_all):
        errors.append(f"outside load in CSS: {m.group(0)[:80]}")
    for s in p.scripts:
        if re.search(r"\bfetch\s*\(|XMLHttpRequest|\bimport\s*\(|WebSocket|EventSource|sendBeacon", s):
            errors.append("a script reaches the network (fetch, XMLHttpRequest, import(), WebSocket)")

    # Tokens and contrast, light and dark
    toks = tokens(p.style)
    if not toks:
        errors.append("no colour tokens in :root: colours must be CSS variables with a light and a dark value")
    for mode, name in ((0, "light"), (1, "dark")):
        surf = {}
        for s in SURFACES:
            if s in toks:
                c = parse_color(resolve(toks[s][mode], toks, mode))
                if c:
                    surf[s] = c
        if not surf:
            errors.append(f"{name}: no --page token to measure contrast on")
            continue
        for t in TEXT_TOKENS:
            if t not in toks:
                continue
            for sname, sc in surf.items():
                c = parse_color(resolve(toks[t][mode], toks, mode), sc)
                if c and ratio(c, sc) < 4.5:
                    errors.append(f"{name}: --{t} on --{sname} is {ratio(c, sc):.2f}:1, text needs 4.5:1")
        for t in MARK_TOKENS:
            if t not in toks or t in TEXT_TOKENS:
                continue
            for sname, sc in surf.items():
                c = parse_color(resolve(toks[t][mode], toks, mode), sc)
                if c and ratio(c, sc) < 3:
                    errors.append(f"{name}: --{t} on --{sname} is {ratio(c, sc):.2f}:1, chart marks need 3:1")
        if "pale" in toks:
            for sname, sc in surf.items():
                c = parse_color(resolve(toks["pale"][mode], toks, mode), sc)
                if c and ratio(c, sc) < 1.5:
                    warns.append(f"{name}: --pale on --{sname} is {ratio(c, sc):.2f}:1, faded marks vanish under 1.5:1")
        for t, (lv, dv) in toks.items():
            c = parse_color(resolve((lv, dv)[mode], toks, mode))
            if c:
                h, l_, s_ = colorsys.rgb_to_hls(*c)
                if 0.66 <= h <= 0.80 and s_ > 0.35 and 0.2 < l_ < 0.8 and t in ("accent", "s1"):
                    warns.append(f"{name}: --{t} is purple or indigo, the most common generated-page colour")

    # Colours written outside the tokens
    css_rules = re.sub(r":root\s*\{[^}]*\}", "", p.style)
    literal = re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)", css_rules + " " + styles_inline)
    for tag, a, _ in p.elements:
        for k in ("fill", "stroke", "color", "stop-color", "bgcolor"):
            v = a.get(k, "")
            if re.match(r"#|rgb|hsl", v):
                literal.append(v)
    for s in p.scripts:
        literal += re.findall(r"['\"](#[0-9a-fA-F]{3,8})['\"]", s)
    if literal:
        warns.append(f"{len(set(literal))} colour(s) written outside the tokens ({', '.join(sorted(set(literal))[:6])}): "
                     "use var(--token), or a new grey per element creeps in")

    # Type sizes
    sizes = sorted({float(x) for x in re.findall(r"font-size\s*:\s*([\d.]+)px", css_all)}
                   | {float(x) for x in re.findall(r"font:\s*\d*\s*([\d.]+)px", css_all)}
                   | {float(a["font-size"].rstrip("px")) for _, a, _ in p.elements if re.fullmatch(r"[\d.]+(px)?", a.get("font-size", ""))})
    if len(sizes) > 6:
        warns.append(f"{len(sizes)} font sizes ({', '.join(f'{s:g}' for s in sizes)}): keep to 6 or fewer")
    near = [(a, b) for a, b in zip(sizes, sizes[1:]) if b - a <= 1]
    if near:
        warns.append("near-identical font sizes " + ", ".join(f"{a:g}/{b:g}px" for a, b in near) + ": pick one of each pair")
    small = [s for s in sizes if s < 12]
    if small:
        warns.append(f"text under 12px ({', '.join(f'{s:g}' for s in small)}): too small to read")

    # Spacing on the 4/8 px scale
    off = set()
    css_no_media_print = re.sub(r"@page\s*\{[^}]*\}", "", css_all)
    for prop, val in re.findall(r"(?<![\w-])((?:margin|padding)(?:-(?:top|right|bottom|left|block|inline))?|gap|row-gap|column-gap)\s*:\s*([^;}\"]+)", css_no_media_print):
        for px in re.findall(r"(-?[\d.]+)px", val):
            v = abs(float(px))
            if v > 2 and v % 4:
                off.add(f"{prop}:{px}px")
    if off:
        warns.append(f"spacing off the 4/8 px scale: {', '.join(sorted(off)[:8])}")

    # Accessible charts
    for a in p.svgs:
        hidden = a.get("aria-hidden") == "true"
        if not hidden and not (a.get("role") == "img" and a.get("aria-label", "").strip()):
            errors.append("an <svg> without role=\"img\" and an aria-label (or aria-hidden=\"true\" for decoration)")
            break
    charts = [a for a in p.svgs if a.get("role") == "img" and "spark" not in a.get("class", "") and "meter" not in a.get("class", "")]
    no_tip = [a for a in charts if a.get("_titles", 0) == 0]
    if no_tip:
        warns.append(f"{len(no_tip)} chart(s) with no <title> tooltips on their marks")
    for tag, a, _ in p.elements:
        if a.get("role") == "img" and tag != "svg" and not a.get("aria-label", "").strip():
            errors.append(f"<{tag} role=\"img\"> without an aria-label")

    # Generated-look tells
    text_all = " ".join(t for t, _ in p.texts)
    if re.search(r"(linear|radial|conic)-gradient", css_all):
        warns.append("gradient: flat colour reads as designed, gradients read as generated")
    emoji = re.findall(r"[\U0001F300-\U0001FAFF☀-⛿✀-➿\U0001F000-\U0001F2FF]", text_all)
    if emoji:
        warns.append(f"emoji in the page ({''.join(sorted(set(emoji))[:5])}): use words, or ▲ ▼ for changes")
    if re.search(r"text-transform\s*:\s*uppercase", css_all):
        warns.append("text-transform: uppercase: ALL-CAPS labels are a generated-page tell; use sentence case")
    caps = [t.strip() for t, tg in p.texts if re.search(r"\b[A-Z]{3,}\s+[A-Z]{3,}\b", t) and "style" not in tg]
    if caps:
        warns.append(f"ALL-CAPS text: {caps[0][:50]!r}")
    dots = [t.strip() for t, _ in p.texts if t.count(" · ") >= 2]
    if dots:
        warns.append(f"'A · B · C' meta string: {dots[0][:60]!r}: write a sentence instead")
    boxy = ("card", "panel", "tile")
    nested = [tag for tag, a, anc in p.elements
              if any(b in a.get("class", "").split() for b in boxy) and any(b in anc for b in boxy)]
    if nested:
        warns.append("a card inside a card: flatten it, use spacing or a hairline instead")
    for m in re.finditer(r"(box-shadow|drop-shadow)\s*[:(]\s*([^;}]+)", css_all):
        shadow = re.sub(r"(rgba?|hsla?|var)\([^)]*\)|#[0-9a-fA-F]+|inset", " ", m.group(2))
        lens = [float(x) for x in re.findall(r"(?<![\w.])(-?[\d.]+)(?:px)?(?![\w%])", shadow)]
        if len(lens) >= 3 and lens[2] >= 12:
            warns.append(f"soft glow shadow ({m.group(0)[:50]}): use a hairline")
            break
    pills = len(re.findall(r"border-radius\s*:\s*(?:999+px|50%|[1-9]\d{2,}px)", css_all))
    if pills >= 3:
        warns.append(f"{pills} fully round shapes: not everything is a pill")
    if re.search(r"border-(?:left|right|inline-start)\s*:\s*(?:[3-9]|\d{2,})px", css_all) or \
            re.search(r"border-(?:left|right)-width\s*:\s*(?:[3-9]|\d{2,})px", css_all):
        warns.append("a thick stripe along a side: a generated-page tell")
    if re.search(r"@keyframes|animation\s*:|requestAnimationFrame|setInterval", css_all + " ".join(p.scripts)):
        warns.append("animation: numbers that count up or move on load distract; show them still")
    centred = len(re.findall(r"text-align\s*:\s*center", css_all))
    if centred >= 3:
        warns.append(f"text-align: center used {centred} times: left-align text, right-align numbers")
    bad_num = re.findall(r"\bNaN\b|\bundefined\b|\bnull\b|\bInfinity\b|[−-]0(?:\.0+)?%|(?<![\d.])0\.0%|\b1 (?:orders|items|units|customers|products|refunds|days|weeks|sessions)\b", text_all)
    if bad_num:
        warns.append(f"broken numbers in the text: {', '.join(sorted(set(bad_num))[:5])}")
    if re.search(r"lorem ipsum|TODO|TBD|\[insert", raw, re.I):
        errors.append("placeholder text left in the page")
    h2s = []
    for t, tg in p.texts:
        if tg and tg[-1] == "h2":
            h2s.append(t.strip())
    short = [h for h in h2s if len(h.split()) < 3 and h.lower() != "what stands out"]
    if short:
        warns.append(f"chart titles that only name the chart ({', '.join(repr(h) for h in short[:3])}): "
                     "state the finding, put the unit in the subtitle")

    # Numbers: honest display, agreement, and your separate working
    data: dict[str, list] = {}
    for tag, a, _ in p.elements:
        k = a.get("data-key")
        if not k:
            continue
        if "data-value" in a:
            v = json.loads(a["data-value"])
            vals = [v]
            problem = honest(a.get("_text", ""), v)
            if problem:
                errors.append(f"{k}: {problem}")
        elif "data-values" in a:
            vals = json.loads(a["data-values"])
        else:
            continue
        if k in data and data[k] != vals:
            errors.append(f"{k}: appears twice with different numbers ({data[k][:3]} vs {vals[:3]})")
        data[k] = vals
    if args.expect:
        exp = json.load(open(args.expect, encoding="utf-8"))
        for expr, want in exp.items():
            try:
                got = evaluate(expr, data)
            except (KeyError, IndexError, ValueError) as e:
                errors.append(f"expect {expr}: not on the page ({e}); keys: {', '.join(sorted(data))}")
                continue
            if got is None or abs(got - want) > max(0.01, 1e-6 * abs(want)):
                errors.append(f"expect {expr}: the page has {got}, your working says {want}")
        print(f"checked {len(exp)} expected numbers against {len(data)} keys on the page")
    elif not data:
        warns.append("no data-key numbers on the page, so nothing could be checked against your working")

    for e in errors:
        print("ERROR", e)
    for w in warns:
        print("WARN ", w)
    print(f"{len(errors)} errors, {len(warns)} warnings, {len(sizes)} font sizes, {len(p.svgs)} svgs")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
