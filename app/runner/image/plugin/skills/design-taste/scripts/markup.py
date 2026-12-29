"""Reads an HTML or SVG file and works out each element's style without a browser. Standard library only.

It knows what a one-file page needs: style blocks and attributes, class, id, tag and attribute selectors, descendant
and child combinators, custom properties, light-dark() (the light side), inheritance. It doesn't do layout. Rules in
print, dark or narrow-screen media blocks are left out, because the checks describe the page as first opened.
"""
from __future__ import annotations

import colorsys
import re
from functools import lru_cache
from html.parser import HTMLParser

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
INHERITED = {"color", "font-size", "font-family", "font-weight", "font-style", "text-align", "text-transform",
             "letter-spacing", "line-height", "font-variant-numeric", "white-space", "fill", "stroke", "stroke-width",
             "stroke-dasharray", "text-anchor"}
UA = {"h1": {"font-size": "32px", "font-weight": "700"}, "h2": {"font-size": "24px", "font-weight": "700"},
      "h3": {"font-size": "18.7px", "font-weight": "700"}, "b": {"font-weight": "700"}, "strong": {"font-weight": "700"},
      "th": {"font-weight": "700", "text-align": "center"}, "em": {"font-style": "italic"}, "i": {"font-style": "italic"},
      "small": {"font-size": "0.83em"}, "code": {"font-family": "monospace"}, "pre": {"font-family": "monospace"}}
NAMED = {"white": "#ffffff", "black": "#000000", "red": "#ff0000", "green": "#008000", "blue": "#0000ff", "gray": "#808080",
         "grey": "#808080", "purple": "#800080", "indigo": "#4b0082", "teal": "#008080", "orange": "#ffa500",
         "gold": "#ffd700", "beige": "#f5f5dc", "ivory": "#fffff0", "linen": "#faf0e6", "cornsilk": "#fff8dc",
         "navy": "#000080", "crimson": "#dc143c", "tomato": "#ff6347", "coral": "#ff7f50", "violet": "#ee82ee",
         "slategray": "#708090", "whitesmoke": "#f5f5f5", "silver": "#c0c0c0", "yellow": "#ffff00"}


# ---------------------------------------------------------------- colour
def parse_color(s: str | None):
    """(r, g, b, alpha) in 0..1, or None for anything that isn't one plain colour."""
    if not s:
        return None
    s = s.strip().lower().replace("!important", "").strip()
    s = NAMED.get(s, s)
    if s == "transparent":
        return (0.0, 0.0, 0.0, 0.0)
    m = re.fullmatch(r"#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})", s)
    if m:
        h = m.group(1)
        h = "".join(c * 2 for c in h) if len(h) < 6 else h
        v = [int(h[i:i + 2], 16) / 255 for i in range(0, len(h), 2)]
        return tuple(v[:3]) + ((v[3],) if len(v) == 4 else (1.0,))
    m = re.fullmatch(r"(rgba?|hsla?)\(([^()]*)\)", s)
    if not m:
        return None
    parts = [p for p in re.split(r"[\s,/]+", m.group(2).strip()) if p]
    try:
        al = float(parts[3].rstrip("%")) / (100 if parts[3].endswith("%") else 1) if len(parts) > 3 else 1.0
        if m.group(1).startswith("rgb"):
            c = [float(p.rstrip("%")) / (100 if p.endswith("%") else 255) for p in parts[:3]]
        else:
            h_, s_, l_ = float(parts[0].replace("deg", "")) / 360, float(parts[1].rstrip("%")) / 100, float(parts[2].rstrip("%")) / 100
            c = list(colorsys.hls_to_rgb(h_ % 1, l_, s_))
    except (ValueError, IndexError):
        return None
    return tuple(c) + (al,) if len(c) == 3 else None


def over(c, ground):
    """c with its alpha, laid over an opaque ground."""
    return tuple(a * c[3] + b * (1 - c[3]) for a, b in zip(c[:3], ground[:3])) + (1.0,)


def luminance(c) -> float:
    f = lambda v: v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])


def contrast(a, b) -> float:
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def hsv(c) -> tuple:
    """(hue 0..360, saturation 0..1, value 0..1)."""
    h, s, v = colorsys.rgb_to_hsv(*c[:3])
    return h * 360, s, v


def hexed(c) -> str:
    return "#" + "".join(f"{round(v * 255):02X}" for v in c[:3])


# ---------------------------------------------------------------- the tree
class Node:
    __slots__ = ("tag", "attrs", "parent", "kids", "text", "classes", "_css")

    def __init__(self, tag, attrs, parent):
        self.tag, self.attrs, self.parent, self.kids, self.text = tag, attrs, parent, [], ""
        self.classes = set(attrs.get("class", "").split())
        self._css = None

    def walk(self):
        yield self
        for k in self.kids:
            if isinstance(k, Node):
                yield from k.walk()

    def elements(self) -> list:
        return [k for k in self.kids if isinstance(k, Node)]

    def words(self) -> str:
        """The text a reader sees in this element (chart tooltips and styles left out)."""
        if self.tag in ("style", "script", "title", "desc"):
            return ""
        return re.sub(r"\s+", " ", " ".join(k if isinstance(k, str) else k.words() for k in self.kids)).strip()

    def own_text(self) -> str:
        return re.sub(r"\s+", " ", " ".join(k for k in self.kids if isinstance(k, str))).strip()

    def inside(self, *tags) -> bool:
        p = self.parent
        while p is not None:
            if p.tag in tags:
                return True
            p = p.parent
        return False


class _Builder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", {}, None)
        self.at, self.styles, self.scripts, self.problems = self.root, [], [], []

    def handle_starttag(self, tag, attrs):
        n = Node(tag, {k: v or "" for k, v in attrs}, self.at)
        self.at.kids.append(n)
        if tag not in VOID:
            self.at = n

    def handle_startendtag(self, tag, attrs):
        self.at.kids.append(Node(tag, {k: v or "" for k, v in attrs}, self.at))

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        n = self.at
        while n.parent is not None and n.tag != tag:
            n = n.parent
        if n.parent is None:
            self.problems.append(f"stray </{tag}>")
            return
        m = self.at
        while m is not n:
            if m.tag not in ("p", "li", "td", "th", "tr", "option", "dt", "dd"):
                self.problems.append(f"<{m.tag}> is not closed before </{tag}>")
            m = m.parent
        self.at = n.parent

    def handle_data(self, data):
        if self.at.tag == "style":
            self.styles.append(data)
        elif self.at.tag == "script":
            self.scripts.append(data)
        elif data.strip():
            self.at.kids.append(data)


# ---------------------------------------------------------------- the stylesheet
_SIMPLE = re.compile(r"([#.]?[\w-]+|\*)|(\[[^\]]*\])|(::?[\w-]+(?:\([^)]*\))?)")


def _blocks(css: str, keep=True):
    """(selector, declarations) of every rule that applies on a wide light screen."""
    i, n = 0, len(css)
    while i < n:
        j = css.find("{", i)
        if j < 0:
            return
        head = css[i:j].strip()
        depth, k = 1, j + 1
        while k < n and depth:
            depth += {"{": 1, "}": -1}.get(css[k], 0)
            k += 1
        inner = css[j + 1:k - 1]
        head = head.rsplit(";", 1)[-1].strip()
        if head.startswith("@"):
            if head.startswith("@media") and not re.search(r"print|max-width|dark|reduce", head) or head.startswith(("@layer", "@supports")):
                yield from _blocks(inner)
        elif head:
            yield head, inner
        i = k


def declarations(body: str) -> dict:
    out = {}
    for part in re.split(r";(?![^(]*\))", body):
        k, sep, v = part.partition(":")
        if sep:
            out[k.strip().lower() if not k.strip().startswith("--") else k.strip()] = v.replace("!important", "").strip()
    return out


def _expand(d: dict) -> dict:
    """Shorthands the checks need, written out."""
    out = dict(d)
    if "font" in d:
        m = re.search(r"(?:^|\s)([\d.]+(?:px|rem|em|pt|%))(?:\s*/\s*([\w.]+))?\s+(.+)$", d["font"])
        if m:
            out.setdefault("font-size", m.group(1))
            out.setdefault("font-family", m.group(3))
            out.setdefault("line-height", m.group(2) or "1.4")
            w = re.search(r"\b([1-9]00|bold)\b", d["font"][:m.start(1)])
            out.setdefault("font-weight", w.group(1) if w else "400")
            if "italic" in d["font"][:m.start(1)]:
                out.setdefault("font-style", "italic")
    if "background" in d and "background-color" not in d:
        flat = re.sub(r"(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[^()]|\([^()]*\))*\)|url\([^)]*\)", " ", d["background"])
        m = re.search(r"#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)|var\([^)]*\)|light-dark\((?:[^()]|\([^()]*\))*\)|\b[a-z]+\b", flat)
        if m:
            out["background-color"] = m.group(0)
    return out


class Sheet:
    def __init__(self, css: str):
        css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        self.rules, self.pseudo, self.raw = [], [], css
        for n, (head, body) in enumerate(_blocks(css)):
            d = _expand(declarations(body))
            for sel in head.split(","):
                sel = sel.strip()
                (self.pseudo if re.search(r"::|:(before|after)", sel) else self.rules).append((self._weight(sel), n, self._parse(sel), d, sel))

    @staticmethod
    def _weight(sel):
        return (sel.count("#"), len(re.findall(r"\.[\w-]+|\[|(?<!:):(?!:)[\w-]+", sel)), len(re.findall(r"(?<![.#\w-])[a-z][\w-]*", sel)))

    @staticmethod
    def _parse(sel):
        """[(compound, how it relates to the one before)], last first."""
        parts, rel = [], " "
        for tok in re.findall(r"[>+~]|(?:\[[^\]]*\]|\([^)]*\)|[^\s>+~\[(])+", sel):
            if tok in ">+~":
                rel = tok
            else:
                parts.append(([m.group(0) for m in _SIMPLE.finditer(tok)], rel))
                rel = " "
        return parts[::-1]

    @staticmethod
    def _fits(node, compound) -> bool:
        for t in compound:
            if t == "*" or t == ":root" and node.tag in ("html", "svg"):
                continue
            if t[0] == ".":
                ok = t[1:] in node.classes
            elif t[0] == "#":
                ok = node.attrs.get("id") == t[1:]
            elif t[0] == "[":
                m = re.fullmatch(r"\[([\w-]+)(?:([~|^$*]?=)[\"']?([^\"']*)[\"']?)?\]", t)
                ok = bool(m) and m.group(1) in node.attrs and (m.group(2) is None or m.group(3) in node.attrs[m.group(1)])
            elif t[0] == ":":
                sibs = node.parent.elements() if node.parent else [node]
                ok = {":first-child": sibs[0] is node, ":last-child": sibs[-1] is node}.get(t, False)
            else:
                ok = node.tag == t.lower()
            if not ok:
                return False
        return True

    def matches(self, node, chain) -> bool:
        if not chain or not self._fits(node, chain[0][0]):
            return False
        rel, rest = chain[0][1], chain[1:]
        if not rest:
            return True
        if rel in "+~":
            sibs = node.parent.elements() if node.parent else []
            before = sibs[:sibs.index(node)] if node in sibs else []
            return any(self.matches(s, rest) for s in (before[-1:] if rel == "+" else before))
        p = node.parent
        while p is not None:
            if self.matches(p, rest):
                return True
            if rel == ">":
                return False
            p = p.parent
        return False


class Doc:
    """doc.root to walk; doc.css(node) for its style; doc.ground(node) for the colour behind it."""

    def __init__(self, raw: str):
        b = _Builder()
        b.feed(raw)
        b.close()
        self.root, self.scripts, self.problems = b.root, b.scripts, b.problems
        n = b.at
        while n.parent is not None:
            if n.tag not in ("html", "body", "p", "li"):
                self.problems.append(f"<{n.tag}> is never closed")
            n = n.parent
        self.sheet = Sheet("\n".join(b.styles))
        self.vars = {}
        for _, _, chain, d, sel in self.sheet.rules:
            if re.fullmatch(r":root|html|body|svg", sel):
                self.vars.update({k: v for k, v in d.items() if k.startswith("--")})
        self.nodes = [x for x in self.root.walk() if x.tag != "#root"]

    def resolve(self, v: str, local: dict, depth=0) -> str:
        """var() and light-dark() replaced by what they stand for in light mode."""
        if depth > 8 or not v or ("var(" not in v and "light-dark(" not in v):
            return v
        v = re.sub(r"var\(\s*(--[\w-]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)",
                   lambda m: local.get(m.group(1), self.vars.get(m.group(1), (m.group(2) or "").strip())), v)
        v = re.sub(r"light-dark\(((?:[^(),]|\([^()]*\))+),(?:[^()]|\([^()]*\))+\)", r"\1", v)
        return self.resolve(v, local, depth + 1)

    def css(self, node) -> dict:
        if node._css is not None:
            return node._css
        up = self.css(node.parent) if node.parent is not None else {"font-size": "16px", "color": "#000", "font-weight": "400"}
        own = dict(UA.get(node.tag, {}))
        for _, _, chain, d, _ in sorted((r for r in self.sheet.rules if self.sheet.matches(node, r[2])), key=lambda r: r[:2]):
            own.update(d)
        for k in ("fill", "stroke", "color", "font-size", "font-weight", "font-family", "letter-spacing", "bgcolor", "stroke-width"):
            if k in node.attrs and k not in own:
                own["background-color" if k == "bgcolor" else k] = node.attrs[k]
        own.update(_expand(declarations(node.attrs.get("style", ""))))
        local = {k: v for k, v in {**up, **own}.items() if k.startswith("--")}
        out = {k: v for k, v in up.items() if k in INHERITED or k.startswith("--")}
        for k, v in own.items():
            v = self.resolve(v, local) if not k.startswith("--") else v
            if v == "inherit":
                v = up.get(k, "")
            out[k] = v
        out["font-size"] = f"{self._px(out.get('font-size', '16px'), up)}px"
        node._css = out
        return out

    @staticmethod
    def _px(v: str, up: dict) -> float:
        base = float(up["font-size"][:-2])
        m = re.match(r"([\d.]+)(px|rem|em|pt|%)?", v.strip())
        if not m:
            m = re.search(r"clamp\([^,]+,[^,]+,\s*([\d.]+)(px|rem|em)", v)
            if not m:
                return base
        n = float(m.group(1))
        return n * {"px": 1, None: 1, "rem": 16, "em": base, "pt": 4 / 3, "%": base / 100}[m.group(2)]

    def size(self, node) -> float:
        return float(self.css(node)["font-size"][:-2])

    @lru_cache(maxsize=None)
    def ground(self, node):
        """The opaque colour behind an element: its nearest filled ancestor over white."""
        if node is None:
            return (1.0, 1.0, 1.0, 1.0)
        c = parse_color(self.css(node).get("background-color"))
        if c and c[3] >= 0.999:
            return c
        under = self.ground(node.parent)
        return over(c, under) if c and c[3] > 0 else under


def lengths(v: str | None) -> list:
    """The px numbers in a value: '1px solid #ccc' -> [1.0]."""
    return [float(x) * (16 if u == "rem" else 1) for x, u in re.findall(r"(?<![\w#.-])([\d.]+)(px|rem)\b", v or "")]
