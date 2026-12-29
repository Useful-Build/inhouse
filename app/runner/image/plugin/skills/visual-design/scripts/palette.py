"""One set of colours for a file, worked out from the palette you chose in the plan. There is no default palette.

    from palette import Palette
    p = Palette({"accent": "#2F6B4F"})                              # the least: one main colour
    p = Palette({"accent": ..., "support": ..., "ink": ..., "ground": ..., "series": [...]})
    p.light["accent"], p.dark["accent"], p.series(4)

    python3 palette.py $TMPDIR/plan.json                            # see every colour and its contrast before you build

accent: the main colour. support: a second one, for context bars, bands and covers. ink: text, when you don't want a
near-black with a trace of the accent. ground: the page, white unless you say. series: 2 to 5 colours, only when a chart
has categories of equal weight; left out, a set is worked out from the accent. Every set is measured for red-green
colour blindness.

What the kit still decides, because it's about being read: text is moved in lightness (never in hue) until it passes
4.5:1, large numbers and bars 3:1, and data never takes a red that looks like the red for "bad".
"""
from __future__ import annotations

import json
import math

WHITE = "#FFFFFF"
KEYS = ("accent", "support", "ink", "ground", "series")
GOOD, BAD, WARN = ("#237A37", "#5CC97E"), ("#B42318", "#FF8B7E"), ("#8F5206", "#E9A23B")      # status only: (light, dark)


# ---------------------------------------------------------------- colour maths (WCAG 2 contrast, OKLab, colour blindness)
def rgb(h: str) -> tuple:
    h = h.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        raise ValueError(f"{h!r} is not a #RRGGBB colour")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def to_hex(c) -> str:
    return "#" + "".join(f"{round(max(0.0, min(1.0, v)) * 255):02X}" for v in c)


def _lin(c):
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)


def _gam(c):
    return tuple(12.92 * v if v <= 0.0031308 else 1.055 * max(v, 0.0) ** (1 / 2.4) - 0.055 for v in c)


def luminance(h: str) -> float:
    r, g, b = _lin(rgb(h))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a: str, b: str) -> float:
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def _oklab(lin):
    r, g, b = lin
    l_ = max(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0) ** (1 / 3)
    m = max(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0) ** (1 / 3)
    s = max(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b, 0) ** (1 / 3)
    return (0.2104542553 * l_ + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l_ - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l_ + 0.7827717662 * m - 0.8086757660 * s)


def oklch(h: str) -> tuple:
    """(lightness 0..1, chroma, hue in degrees)."""
    L, a, b = _oklab(_lin(rgb(h)))
    return L, math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360


def from_oklch(L: float, C: float, H: float) -> str:
    """The nearest sRGB colour: chroma is reduced until it fits."""
    while True:
        a, b = C * math.cos(math.radians(H)), C * math.sin(math.radians(H))
        l_, m, s = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, \
            (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
        lin = (4.0767416621 * l_ - 3.3077115913 * m + 0.2309699292 * s,
               -1.2684380046 * l_ + 2.6097574011 * m - 0.3413193965 * s,
               -0.0041960863 * l_ - 0.7034186147 * m + 1.7076147010 * s)
        if C <= 0.0005 or all(-0.0005 <= v <= 1.0005 for v in lin):
            return to_hex(_gam(lin))
        C *= 0.96


# Machado et al. 2009, severity 1.0, applied to linear RGB
_CVD = {"protan": ((0.152286, 1.052583, -0.204868), (0.114503, 0.786281, 0.099216), (-0.003882, -0.048116, 1.051998)),
        "deutan": ((0.367322, 0.860646, -0.227968), (0.280085, 0.672501, 0.047413), (-0.011820, 0.042940, 0.968881))}


def difference(a: str, b: str, vision: str | None = None) -> float:
    """How far apart two colours look (OKLab distance x 100), optionally with red-green colour blindness."""
    la, lb = _lin(rgb(a)), _lin(rgb(b))
    if vision:
        m = _CVD[vision]
        la, lb = (tuple(max(0.0, min(1.0, sum(k * v for k, v in zip(row, c)))) for row in m) for c in (la, lb))
    return 100 * math.dist(_oklab(la), _oklab(lb))


def hue_gap(a: float, b: float) -> float:
    return abs((a - b + 180) % 360 - 180)


def fit(color: str, ground: str, target: float) -> str:
    """color moved in lightness only (its hue stays) until it reaches the contrast target on ground."""
    L, C, H = oklch(color)
    step = -0.01 if luminance(ground) > 0.4 else 0.01
    out = to_hex(rgb(color))
    while contrast(out, ground) < target and 0 < L < 1:
        L += step
        out = from_oklch(max(0.0, min(1.0, L)), C, H)
    return out


def mix(a: str, b: str, share: float) -> str:
    """a with a share of b in it, 0 to 1."""
    return to_hex(tuple(x * (1 - share) + y * share for x, y in zip(rgb(a), rgb(b))))


def apart(a: str, b: str) -> tuple:
    """(how far apart two colours look, the same with red-green colour blindness). 9 and 5 are the least for two series."""
    return difference(a, b), min(difference(a, b, "protan"), difference(a, b, "deutan"))


# ---------------------------------------------------------------- the palette
class Palette:
    """light and dark: {token: "#RRGGBB"}, all worked out from the colours given. See the top of this file for the keys."""

    def __init__(self, colours: dict):
        if not isinstance(colours, dict) or not colours.get("accent"):
            raise ValueError('choose the palette first: a dict such as {"accent": "#RRGGBB", "support": "#RRGGBB"}, from your plan')
        extra = set(colours) - set(KEYS)
        if extra:
            raise ValueError(f"palette takes {', '.join(KEYS)}, not {', '.join(sorted(extra))}")
        one = lambda k: to_hex(rgb(colours[k])) if colours.get(k) else None
        self.given, self.support, self.ground = one("accent"), one("support"), one("ground") or WHITE
        self.C, self.H = oklch(self.given)[1:]
        if self.C < 0.03:
            self.C = 0.0
        dark_text = self._tinted(0.22, 0.03)
        lum = luminance(self.ground)
        if 0.1 < lum < 0.3:
            raise ValueError(f"ground {self.ground} is a mid tone: neither dark nor light text reads well on it. Go lighter or darker")
        night = lum <= 0.1
        ink = one("ink") or (self._tinted(0.95, 0.01) if night else dark_text)
        if contrast(ink, self.ground) < 7:
            raise ValueError(f"ink {ink} on ground {self.ground} is {contrast(ink, self.ground):.1f}:1, needs 7:1")
        self._on_dark, self._on_light = WHITE, dark_text if night else ink
        self.light = self._mode(self.ground, ink, night)
        self.dark = self.light if night else self._mode(self._tinted(0.18, 0.012), self._tinted(0.95, 0.01), True)
        # A field is the accent as a large flat area, deep a darker one for a cover: text on them must read.
        self.field = self.given
        if contrast(self._text_on(self.field), self.field) < 4.5:
            self.field = fit(self.field, WHITE, 4.5)
        s = self.support
        self.deep = s if s and contrast(s, WHITE) >= 7 else fit(from_oklch(min(0.36, oklch(self.given)[0]), self.C, self.H), WHITE, 7)
        self.on_field, self.on_field_soft = self.on(self.field)
        self._series(colours.get("series") or [])
        if difference(self.light["accent"], self.given) > 12:
            print(f"NOTE  {self.given} is too faint on {self.ground} for small text, so there it's {self.light['accent']}, and {self.light['mark']} in charts. Large fields keep it as given")
        if difference(self.light["mark"], fit(self.given, self.ground, 3.1)) > 8:
            print(f"NOTE  the accent is close to a status colour, so charts and the lead number use {self.light['mark']}" + ("" if s else ". A support colour gives you the choice"))

    def _tinted(self, light: float, chroma: float) -> str:
        """A neutral with a trace of the accent, so a file feels like one material. A black accent gives plain grey."""
        return from_oklch(light, min(chroma, self.C * 0.25), self.H)

    def _mode(self, ground: str, ink: str, night: bool) -> dict:
        i = int(night)
        wash = lambda share: mix(ground, self.support or self.given, share / 100)
        t = {"page": ground, "ink": ink, "line": mix(ground, ink, 0.13), "prev": mix(ground, ink, 0.52),
             "wash": next((wash(k) for k in range(6, 40, 2) if contrast(wash(k), ground) >= 1.08), wash(40))}
        hard = min((ground, t["wash"]), key=lambda g: contrast(ink, g))       # text must pass on the band as well as the page
        reads = lambda c, least=4.5: fit(c, hard, least)
        t["muted"] = reads(mix(ground, ink, 0.72))
        for k, c in (("good", GOOD), ("bad", BAD), ("warn", WARN)):
            t[k] = reads(c[i])
        t["accent"] = reads(self.given)
        t["mark"] = self._mark(t, lambda c: reads(c, 4.5 if night else 3.1), night)
        t["pale"] = self._pale(t, night)
        return t

    def _mark(self, t: dict, reads, night: bool) -> str:
        """The colour for data and the lead number (large, so 3:1 is enough): the accent, unless a reader could take it for
        the red that means bad."""
        def clear(c):
            eye, blind = apart(c, t["bad"])
            return eye >= 12 and blind >= 6
        first = reads(self.given)
        L, C, H = oklch(first)
        away = 1 if night else -1
        shades = [reads(from_oklch(x, C, H)) for d in (*range(3, 40, 3), *range(-3, -40, -3)) for x in [L + away * d / 100] if 0.15 < x < 0.95]
        second = [reads(self.support)] if self.support else []
        near = 0 if C > 0.05 and hue_gap(H, oklch(BAD[0])[2]) <= 25 else 4      # a red accent gives way to the support colour at once
        return next((c for c in [first] + shades[:near] + second + shades[near:] if clear(c)), t["ink"])

    def _pale(self, t: dict, night: bool) -> str:
        """Context bars: the support colour as given when it's quiet enough to sit behind the mark, else a tint of it (or of
        the accent)."""
        s, ground = self.support, t["page"]
        if s and oklch(s)[1] <= 0.09 and 1.35 <= contrast(s, ground) <= contrast(t["mark"], ground) / 1.7 and min(apart(s, t["mark"])) >= 12:
            return s
        _, C, H = oklch(s or self.given)
        return from_oklch(0.42 if night else 0.84, min(C * 0.6, 0.09), H)

    def _text_on(self, field: str) -> str:
        return max((self._on_dark, self._on_light), key=lambda c: (contrast(c, field) >= 4.5 and c == WHITE, contrast(c, field)))

    def on(self, field: str) -> tuple:
        """(text, softer text) for a flat field in any colour; the softer one never drops under 4.5:1 if the first passes."""
        text = self._text_on(field)
        soft = next((c for c in (mix(text, field, k / 100) for k in range(35, 0, -5)) if contrast(c, field) >= 4.5), text)
        return text, soft

    def _series(self, given: list) -> None:
        """s1 to s5 in both modes: the ones you gave, then colours found around the accent's hue, each as far as possible from
        the rest in every kind of vision."""
        given = [to_hex(rgb(c)) for c in given]
        if len(given) > 5:
            raise ValueError("series: 5 colours at most. Show the top 4 and group the rest as Other")
        for a, b in ((a, b) for i, a in enumerate(given) for b in given[i + 1:]):
            eye, blind = apart(a, b)
            if eye < 9 or blind < 5:
                print(f"WARN  series {a} and {b} look alike" + ("" if eye < 9 else " to a red-green colour-blind reader") + ": move one lighter, darker or to another hue")
        for c in given:
            if contrast(c, self.ground) < 3:
                print(f"WARN  series {c} is {contrast(c, self.ground):.1f}:1 on the page, needs 3:1")
        for mode in ((self.light,) if self.dark is self.light else (self.light, self.dark)):
            page = mode["page"]
            out = given if mode is self.light else [fit(c, page, 3) for c in given]
            out = list(out) or [mode["mark"]]
            pool = [fit(from_oklch(li, 0.12, self.H + h), page, 3) for h in range(0, 360, 20) for li in (0.42, 0.55, 0.68, 0.80)]
            if self.support and not given:
                second = fit(self.support, page, 3)
                if min(apart(second, out[0])) >= 9:
                    out.append(second)
            while len(out) < 5:
                out.append(max(pool, key=lambda c: min(min(apart(c, o)) for o in out)))
            mode.update({f"s{i}": c for i, c in enumerate(out, 1)})

    def series(self, n: int) -> list:
        """n light colours for categories of equal weight. Past 5, group the rest as "Other" in pale."""
        if n > 5:
            raise ValueError("more than 5 series: show the top 4 and group the rest as Other")
        return [self.light[f"s{i}"] for i in range(1, n + 1)]


if __name__ == "__main__":  # look before you commit
    import sys
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        p = Palette(json.load(f)["palette"])
    print(f"field {p.field} with text {p.on_field}, {p.on_field_soft} | cover {p.deep}")
    for k in p.light:
        print(f"{k:7} {p.light[k]} {contrast(p.light[k], p.light['page']):5.2f}:1   dark {p.dark[k]} {contrast(p.dark[k], p.dark['page']):5.2f}:1")
    low = min(min(apart(a, b)) for i, a in enumerate(p.series(5)) for b in p.series(5)[i + 1:])
    print(f"series  {' '.join(p.series(5))}: the closest pair is {low:.0f} apart in the hardest kind of vision (5 is the least)")
