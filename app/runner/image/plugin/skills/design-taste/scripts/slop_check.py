"""Find AI-made styling in a finished file. No browser, no network.

    python3 slop_check.py outputs/page.html [--brand "#RRGGBB,#RRGGBB"] [--keep eyebrow,cream]
    works on .html .svg .pptx .docx .xlsx .pdf (words only) and .png .jpg (chart colours)

Each finding is a tell: a habit that shows up in generated files whatever the subject. One tell proves nothing and may
be the right choice, so single tells are advice. Three or more different ones together are what people recognise: that
is a STACK and exits 1. So does one whole look (cream with a serif and a warm accent, a purple gradient). Tells about
the same boxes (equal cards, one corner radius, border with shadow) count once.
A colour is never a tell because it's unusual or bright: the palette is free as long as it can be read.
--brand: the brand's own colours, comma separated; tells about those hues are dropped. --keep: tells you keep on purpose, by name; say why.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import zipfile
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from markup import Doc, contrast, hexed, hsv, lengths, luminance, parse_color  # noqa: E402

STACK = 3
HYPE = r"unlock\w*|seamless\w*|elevat(?:e|es|ing) your|supercharg\w*|empower\w*|effortless\w*|game[- ]chang\w*|cutting[- ]edge|next[- ]level|revolutioni[sz]\w*|leverag(?:e|ing)|synerg\w*|transformative|world[- ]class|best[- ]in[- ]class|actionable insights?|holistic|robust solutions?|delve|in today's"
EMOJI = re.compile("[\U0001F300-\U0001FAFF\U0001F000-\U0001F2FF\u2600-\u26FF\u2728\u2705\u274C\u2B50\u26A1]")
BOXY = {"div", "section", "article", "li", "a", "aside", "header", "figure"}
STATUS = {"#237A37", "#B42318", "#8F5206"}      # the kits' good, bad and watch: meaning, not palette
BOXES = {"identical-cards", "one-radius", "border-shadow", "soft-shadow", "nested-cards"}      # one habit, counted once


class Report:
    def __init__(self, brand=None, keep=()):
        self.found, self.keep = {}, set(keep)
        self.brand = [hsv(parse_color(b))[0] for b in re.findall(r"#[0-9a-fA-F]{3,8}", brand or "")]

    def add(self, name: str, what: str, fix: str, whole=False):
        if name not in self.keep and name not in self.found:
            self.found[name] = (what, fix, whole)

    def count(self) -> int:
        return len({"boxes" if n in BOXES else n for n in self.found})

    def ours(self, colour) -> bool:
        """Is this one of the brand's own hues?"""
        return any(abs((hsv(colour)[0] - b + 180) % 360 - 180) < 22 for b in self.brand)


# ---------------------------------------------------------------------------------------------------------- words
def words(r: Report, blocks: list) -> None:
    """blocks: the visible strings, one per element."""
    text = "\n".join(blocks)
    hype = re.findall(rf"\b(?:{HYPE})\b", text, re.I)
    if hype:
        r.add("hype", f"hype words: {', '.join(sorted({h.lower() for h in hype})[:4])}", "say what happened, with the number")
    e = EMOJI.findall(text)
    if e:
        r.add("emoji", f"emoji: {''.join(sorted(set(e))[:5])}", "words, or ▲ and ▼ for a change")
    dots = [b for b in blocks if len(re.findall(r"\s[·•|]\s", b)) >= 2 and len(b) < 160]
    if dots:
        r.add("meta-string", f'facts strung on dots: "{dots[0][:60]}"', "a sentence, or separate elements with space between")
    arrows = [b for b in blocks if re.search(r"\S\s*[→➜➔]\s*$", b)]
    if arrows:
        r.add("arrow", f'an arrow glued to a label: "{arrows[0][:40]}"', "drop the arrow")
    nj = re.search(r"\b(?:it's |it is |this is )?not (?:just |only |about )[^.,;\n]{2,40}[.,;]\s*(?:it's|it is|just|but)\b[^.\n]*", text, re.I)
    if nj:
        r.add("slogan", f'a "not X, just Y" line: "{nj.group(0)[:60]}"', "one literal sentence")
    st = [b for b in blocks if len(b) < 60 and re.fullmatch(r"(?:[A-Z][\w']*(?: [\w']+){0,1}\. ){2,}[A-Z][\w']*(?: [\w']+)?\.?", b.strip())]
    if st:
        r.add("slogan", f'a staccato slogan: "{st[0]}"', "one literal sentence")
    cheer = [b for b in blocks if re.search(r"\b(?:welcome back|hello|hi),? ?\w*[!👋]|thank(?:s| you)[!.]?$", b.strip(), re.I) and len(b) < 40]
    if cheer:
        r.add("greeting", f'"{cheer[0]}" where the message should be', "the finding, or what you want them to do")
    tour = [b for b in blocks if re.search(r"\b(click (?:on )?(?:the|any|each) (?:chart|card|tile)|(?:this|in this) (?:chart|dashboard|section|slide|page),? (?:shows|provides|gives|displays|you)|below you(?:'ll| will) find|each bar represents|comprehensive overview)\b", b, re.I)]
    if tour:
        r.add("explains-itself", f'text that describes the page: "{tour[0][:60]}"', "delete it, or state a fact")
    fake = re.findall(r"\b(?:John|Jane) (?:Doe|Smith)\b|\bSarah Chen\b|\bAcme\b", text)
    if fake:
        r.add("invented", f"a made-up name: {fake[0]}", "a real one from the person or the data, or none")
    dashes = [b for b in blocks if re.search(r"\w\s?\u2014\s?\w", b)]
    if len(dashes) >= 4:
        r.add("dashes", f'{len(dashes)} lines joined with long dashes ("{dashes[0][:40]}")', "a full stop or a comma")
    proof = re.search(r"\b(trusted by|loved by|join (?:over )?[\d,]+|as seen in|rated \d(?:\.\d)?/5)\b[^\n]{0,30}", text, re.I)
    if proof:
        r.add("proof", f'a claim of popularity: "{proof.group(0)[:50]}"', "keep it only if the person gave you the fact")
    caps = [b for b in blocks if re.fullmatch(r"[^a-z]*\b[A-Z]{3,}(?:[ &/'-]+[A-Z]{2,})+[^a-z]*", b.strip()) and len(b) < 60]
    if len(caps) >= 2:
        r.add("caps", f'{len(caps)} ALL-CAPS labels ("{caps[0][:30]}")', "sentence case")
    nums = [b for b in blocks if re.fullmatch(r"0\d(?:\s*[/.]\s*\d*)?|\d{2}\s*/", b.strip())]
    if len(nums) >= 2:
        r.add("numbered", f"decorative numbers ({', '.join(n.strip() for n in nums[:3])})", "remove them unless the reader follows them in order")


# ---------------------------------------------------------------------------------------------------------- html, svg
def markup(r: Report, raw: str) -> None:
    d = Doc(raw)
    live = [n for n in d.nodes if not n.inside("head", "script", "style", "defs") and n.tag not in ("head", "style", "script", "title", "meta", "link", "defs", "html")]
    html = [n for n in live if n.tag != "svg" and not n.inside("svg")]
    css = {n: d.css(n) for n in live}
    allcss = d.sheet.raw + " " + " ".join(n.attrs.get("style", "") for n in live)
    words(r, [t for t in (n.own_text() if n.elements() else n.words() for n in live) if t])
    body = next((n for n in d.nodes if n.tag == "body"), d.root)
    ground = d.ground(body)
    h, s, v = hsv(ground)
    heads = [n for n in html if n.tag in ("h1", "h2", "h3") and n.words()]
    serif = lambda n: bool(re.search(r"(?<!sans-)\bserif|georgia|playfair|garamond|fraunces|cambria|iowan|charter|times", css[n].get("font-family", "").replace("sans-serif", "").lower()))

    # colour
    fills = []
    for n in live:
        for k in ("background-color", "color", "fill", "stroke"):
            c = parse_color(css[n].get(k)) if k != "color" or n.words() else None
            if c and c[3] > 0.5 and hsv(c)[1] > 0.3 and hsv(c)[2] > 0.25:
                fills.append(c)
    accents = Counter(round(hsv(c)[0] / 12) for c in fills if not r.ours(c))
    cream = v > 0.88 and 20 <= h <= 65 and s > 0.025 and not r.ours(ground)
    warm = any(5 <= k * 12 <= 30 for k in accents)
    if cream and warm and any(serif(n) for n in heads):
        r.add("cream-serif-clay", f"cream page {hexed(ground)}, serif headline and a clay accent: the best-known generated look", "white, or the brand's ground, and an accent with a reason", whole=True)
    elif cream and (warm or any(serif(n) for n in heads)):
        r.add("cream", f"a cream page ({hexed(ground)}) with {'a clay accent' if warm else 'a serif headline'}", "change one of the two, unless the brand owns them")
    if luminance(ground) < 0.03 and sum(hsv(c)[1] > .7 and hsv(c)[2] > .85 and not r.ours(c) for c in fills) >= 2:
        r.add("dark-neon", f"a near-black page ({hexed(ground)}) with a bright accent", "light by default for anything read or printed")
    violet = sum(234 <= hsv(c)[0] <= 266 and hsv(c)[1] > .5 and hsv(c)[2] > .7 for c in fills if not r.ours(c))      # the bright one; a navy or a plum is a choice
    if violet >= 3 and violet > sum(accents.values()) * 0.3:
        r.add("violet", "a bright indigo or violet accent, a model's first choice", "a colour chosen for this subject")
    grads = [g for g in re.findall(r"(?:linear|radial|conic)-gradient\(((?:[^()]|\([^()]*\))*)\)", allcss)]
    grads = [g for g in grads if len({round(hsv(c)[0] / 20) if hsv(c)[1] > .1 else round(hsv(c)[2] * 4) for c in map(parse_color, re.findall(r"#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([^)]*\)", d.resolve(g, {}))) if c}) > 1 and "repeating" not in g]
    if any(234 <= hsv(c)[0] <= 300 and hsv(c)[1] > .3 for g in grads for c in map(parse_color, re.findall(r"#[0-9a-fA-F]{3,8}", d.resolve(g, {}))) if c and not r.ours(c)):
        r.add("violet-gradient", "a purple or indigo gradient", "one flat colour", whole=True)
    elif grads:
        r.add("gradient", f"{len(grads)} decorative gradient(s)", "flat colour; a ramp only where it encodes data")
    if re.search(r"background-clip\s*:\s*text|text-fill-color\s*:\s*transparent", allcss):
        r.add("gradient-text", "gradient text", "solid ink; emphasise by size or weight")

    # type
    for n in heads:
        parts = [k for k in n.elements() if k.tag in ("em", "i", "span", "b", "strong", "mark") and k.words() and k.words() != n.words()]
        odd = [k for k in parts if css[k].get("color") != css[n].get("color") or css[k].get("font-style", "normal") != css[n].get("font-style", "normal") or css[k].get("font-family") != css[n].get("font-family")]
        if odd and n.tag in ("h1", "h2"):
            r.add("accent-word", f'one word of a headline styled apart ("{odd[0].words()[:24]}")', "one style per headline")
    for n in heads:
        sibs = n.parent.elements()
        i = sibs.index(n)
        k = sibs[i - 1] if i else None
        t = k.words() if k is not None and k in css else ""
        if t and len(t.split()) <= 5 and len(t) < 45 and d.size(k) <= d.size(n) * 0.75 and k.tag not in ("h1", "h2", "h3", "nav", "header", "table"):
            c = css[k]
            pill = (lengths(c.get("border-radius")) or [0])[0] >= 10 and (c.get("background-color") or c.get("border"))
            styled = c.get("text-transform") == "uppercase" or lengths(c.get("letter-spacing")) or re.search(r"0?\.\d+em", c.get("letter-spacing", "")) or "mono" in c.get("font-family", "") or t.isupper()
            coloured = hsv(parse_color(c.get("color")) or (0, 0, 0, 1))[1] > 0.35
            if pill:
                r.add("pill-badge", f'a pill above the title ("{t[:30]}")', "delete it")
            elif styled or coloured:
                r.add("eyebrow", f'a small label above a heading ("{t[:30]}")', "delete it; the heading already says it")
    upper = [n for n in html if css[n].get("text-transform") == "uppercase" and n.own_text()]
    if len(upper) >= 2:
        r.add("caps", f'{len(upper)} ALL-CAPS labels ("{upper[0].own_text()[:30]}")', "sentence case")
    mono = [n for n in html if re.search(r"\bmono|menlo|consolas|courier", css[n].get("font-family", "").lower()) and n.own_text() and n.tag not in ("code", "pre", "kbd", "samp") and not n.inside("code", "pre")]
    if len(mono) >= 2:
        r.add("mono", f'monospace on ordinary text ("{mono[0].own_text()[:30]}")', "the body font; tabular figures for columns of numbers")
    if any(css[n].get("font-weight", "") in ("800", "900") and n.own_text() for n in html):
        r.add("heavy", "weight 800 or 900", "600 at most; make it larger instead")
    mids = [n for n in html if n.own_text() and len(n.own_text()) > 24 and css[n].get("text-align") == "center" and n.tag not in ("th", "td", "button")]
    if len(mids) >= 3:
        r.add("centred", f"{len(mids)} centred blocks of text", "left-align text, right-align numbers")

    # surfaces
    def box(n):
        """(filled or bordered or shadowed, radius, has border, has shadow)"""
        c = css[n]
        bg = parse_color(c.get("background-color"))
        filled = bool(bg and bg[3] > .02 and contrast(d.ground(n), d.ground(n.parent)) > 1.02)
        edge = bool(re.search(r"\b[1-9]\d*(?:\.\d+)?px\s+(?:solid|dashed)", c.get("border", ""))) and "transparent" not in c.get("border", "")
        shade = c.get("box-shadow", "none") not in ("none", "")
        return filled or edge or shade, (lengths(c.get("border-radius")) or [0])[0], edge, shade
    boxes = {n: box(n) for n in html if n.tag in BOXY and n.elements()}
    cards = [n for n, b in boxes.items() if b[0]]
    twins = Counter((id(n.parent), n.attrs.get("class", "").split(" ")[0] or n.tag) for n in cards)
    row = max(twins.values(), default=0)
    if row >= 3:
        r.add("identical-cards", f"{row} identical boxes in a row", "let size follow importance; open space instead of boxes")
    holds = lambda n: any(k.tag in ("h1", "h2", "h3", "h4", "p", "table", "ul", "ol", "svg", "img") for k in n.walk())    # a toggle or a tag isn't a card
    if any(p in cards for n in cards if holds(n) for p in _ups(n)):
        r.add("nested-cards", "a box inside a box", "one container level")
    if len(cards) >= 4:
        radius, count = Counter(boxes[n][1] for n in cards).most_common(1)[0]
        if radius >= 10 and count / len(cards) > 0.8 and count >= 4:
            r.add("one-radius", f"the same {radius:g}px corner on {count} boxes", "square, or smaller corners on smaller things")
    if sum(b[2] and b[3] for b in boxes.values()) >= 3:
        r.add("border-shadow", "border and shadow on the same boxes", "one of them, or space")
    soft = [n for n, b in boxes.items() if b[3] and max(lengths(re.split(r",(?![^(]*\))", css[n]["box-shadow"])[0]) or [0]) >= 12]
    if len(soft) >= 3:
        r.add("soft-shadow", f"a soft shadow under {len(soft)} boxes", "a hairline, or space")
    for n in html:
        c = css[n]
        for side in ("left", "right", "top", "inline-start"):
            v_ = c.get(f"border-{side}", "")
            wide = (lengths(v_) or lengths(c.get(f"border-{side}-width")) or [0])[0]
            tint = [parse_color(x) for x in re.findall(r"#[0-9a-fA-F]+|(?:rgb|hsl)a?\([^)]*\)", v_ + " " + c.get(f"border-{side}-color", ""))]
            if wide >= 3 and "solid" in v_ + c.get(f"border-{side}-style", "") and any(t and hsv(t)[1] > .25 for t in tint) and n.tag not in ("th", "td", "blockquote"):
                r.add("side-stripe", f"a {wide:g}px coloured stripe along a box's {side}", "a full hairline, a pale tint, or nothing")
    if re.search(r"backdrop-filter\s*:\s*(?!none)", allcss):
        r.add("glass", "frosted glass", "an opaque surface")
    if re.search(r"filter\s*:\s*blur\((?!0)", re.sub(r"backdrop-filter[^;]*;", "", allcss)):
        r.add("blob", "a blurred blob or glow", "remove it")
    if re.search(r"@keyframes|animation(?:-name)?\s*:\s*(?!none)|requestAnimationFrame|IntersectionObserver", allcss + " ".join(d.scripts)):
        r.add("motion", "motion on load (fade-ins, counting numbers, pulsing dots)", "show the final state")
    tiles = [n for n in html if 24 <= (lengths(css[n].get("width")) or [0])[0] <= 72 and css[n].get("width") == css[n].get("height") and parse_color(css[n].get("background-color")) and (any(k.tag == "svg" for k in n.elements()) or EMOJI.search(n.words()))]
    if len(tiles) >= 2:
        r.add("icon-tile", f"{len(tiles)} icons in tinted tiles", "no icon, unless it says what the text doesn't")
    # said twice
    for n in heads:
        sibs = n.parent.elements()
        nxt = sibs[sibs.index(n) + 1] if sibs.index(n) + 1 < len(sibs) else None
        if nxt is not None and nxt.tag in ("p", "div", "span") and len(nxt.words()) < 160:
            a, b = (set(re.findall(r"[a-z]{4,}", x.words().lower())) for x in (n, nxt))
            if len(b) >= 3 and len(a & b) / len(b) > 0.6:
                r.add("says-it-twice", f'a line that repeats its heading ("{nxt.words()[:50]}")', "delete it, or give the unit and period")


def _ups(n):
    p = n.parent
    while p is not None:
        yield p
        p = p.parent


# ---------------------------------------------------------------------------------------------------------- pptx
def deck(r: Report, path: str) -> None:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE as T
    from pptx.oxml.ns import qn
    prs = Presentation(path)
    W, H = prs.slide_width, prs.slide_height
    texts, grids, stripes, unders, eyebrows, hues, centred, circles, creams, split = [], 0, [], [], [], set(), 0, 0, 0, 0
    warm = serif = False
    shades = grads = 0

    def flat(shapes):
        for s in shapes:
            yield from flat(s.shapes) if s.shape_type == T.GROUP else [s]

    def fill(s):
        el = s._element.find(".//" + qn("p:spPr"))
        c = el.find(qn("a:solidFill") + "/" + qn("a:srgbClr")) if el is not None else None
        return parse_color("#" + c.get("val")) if c is not None else None

    def big(s):
        return max([q.font.size.pt for p in s.text_frame.paragraphs for q in p.runs if q.font.size] + [0])
    for i, slide in enumerate(prs.slides, 1):
        xml = slide._element.xml if hasattr(slide._element, "xml") else ""
        grads += "<a:gradFill" in xml
        shades += "<a:outerShdw" in xml
        shapes = [s for s in flat(slide.shapes) if s.width is not None and s.left is not None]
        filled = [(s, fill(s)) for s in shapes if s.shape_type in (T.AUTO_SHAPE, T.FREEFORM)]
        filled = [(s, c) for s, c in filled if c]
        txt = [s for s in shapes if s.has_text_frame and s.text_frame.text.strip()]
        for s in txt:
            texts += [p.text for p in s.text_frame.paragraphs if p.text.strip()]
            for p in s.text_frame.paragraphs:
                centred += len(p.text) > 40 and "CENTER" in str(p.alignment)
                for q in p.runs:
                    c = q.font.color
                    if c is not None and c.type is not None and str(c.type).startswith("RGB"):
                        filled.append((None, parse_color(f"#{c.rgb}")))
        serif |= any(re.search(r"georgia|cambria|garamond|playfair|times|caladea", (q.font.name or "").lower()) for s in txt for p in s.text_frame.paragraphs for q in p.runs)
        filled = [(s, c) for s, c in filled if hexed(c) not in STATUS]
        warm |= any(5 <= hsv(c)[0] <= 30 and hsv(c)[1] > .35 and hsv(c)[2] > .25 and not r.ours(c) for _, c in filled)
        hues |= {round(hsv(c)[0] / 30) % 12 for _, c in filled if hsv(c)[1] > .35 and hsv(c)[2] > .25 and not r.ours(c)}
        bg = slide.background.fill
        if bg.type is not None and str(bg.type).startswith("SOLID"):
            c = parse_color(f"#{bg.fore_color.rgb}") if str(bg.fore_color.type).startswith("RGB") else None
            creams += bool(c and hsv(c)[2] > .88 and 20 <= hsv(c)[0] <= 65 and hsv(c)[1] > .025 and not r.ours(c))
        named = slide.shapes.title
        title = named if named is not None and named.has_text_frame and named.text_frame.text.strip() else max((s for s in txt if s.top < H * .5 and len(s.text_frame.text.split()) > 2), key=big, default=None)
        size = big(title) or 28 if title is not None else 0
        blocks = [s for s, _ in filled if s is not None]
        for s in blocks:
            thin_h, thin_w = s.height < H * .02 and s.width > W * .03, s.width < W * .015 and s.height > H * .08
            if title is not None and thin_h and s.width < W * .98 and 0 <= s.top - (title.top + title.height) < H * .06 and abs(s.left - title.left) < W * .03:
                unders.append(i)
            elif thin_w and any(abs(s.left - o.left) < W * .01 and o.width > W * .1 and o.top <= s.top + H * .02 and o.top + o.height >= s.top + s.height * .8 for o in shapes if o is not s) or \
                    (thin_w and (s.left < W * .01 or s.left + s.width > W * .99)) or (thin_h and s.width > W * .9 and (s.top < H * .01 or s.top + s.height > H * .99)):
                stripes.append(i)
            circles += "OVAL" in str(s.auto_shape_type if s.shape_type == T.AUTO_SHAPE else "") and W * .02 < s.width < W * .08 and bool(s.has_text_frame and s.text_frame.text.strip())
        sizes = Counter((round(s.width / W, 2), round(s.height / H, 2)) for s in blocks if s.width > W * .12 and s.height > H * .12)
        grids += any(n >= 3 for n in sizes.values())
        halves = [c for s, c in filled if s is not None and s.height > H * .9 and W * .25 < s.width < W * .75]
        split += bool(halves) and any(luminance(c) < .15 for c in halves)
        if title is not None:
            for s in txt:
                t = s.text_frame.text.strip()
                if s is not title and len(t.split()) <= 5 and 0 <= title.top - s.top < H * .16 and s.top + s.height <= title.top + H * .06 and big(s) and big(s) < size * .7 and abs(s.left - title.left) < W * .03:
                    eyebrows.append((i, t))
    words(r, texts)
    n = max(1, len(prs.slides))
    if unders:
        r.add("title-underline", f"a line under the title (slide {unders[0]})", "space")
    if stripes:
        r.add("side-stripe", f"a coloured strip along an edge (slide {stripes[0]})", "remove it")
    if eyebrows:
        r.add("eyebrow", f'a small label above the title (slide {eyebrows[0][0]}, "{eyebrows[0][1][:30]}")', "delete it")
    if grids >= 2:
        r.add("identical-cards", f"rows of equal filled boxes on {grids} slides", "open columns, a table, or one large thing and its support")
    if grads:
        r.add("gradient", f"gradients on {grads} slide(s)", "flat colour")
    if shades:
        r.add("soft-shadow", f"shadows on {shades} slide(s)", "none")
    if creams > n / 2 and (warm or serif):
        r.add("cream", f"cream slides with {'a clay accent' if warm else 'a serif'}", "change one of the two, unless the brand owns them")
    if centred >= 3:
        r.add("centred", f"{centred} centred paragraphs", "left-align")
    if circles >= 3:
        r.add("icon-tile", f"{circles} icons or numbers in circles", "drop the circles")
    if len(hues) > 4:
        r.add("rainbow", f"{len(hues)} different hues in shapes and text", "one main colour and its support, status colours only for status")
    if split >= 2:
        r.add("split-panel", f"a dark half and a light half on {split} slides", "one ground a slide")


# ---------------------------------------------------------------------------------------------------------- other files
def office(r: Report, path: str) -> None:
    """Word and Excel: the words, the number of fonts and of fill colours."""
    with zipfile.ZipFile(path) as z:
        part = lambda pat: "\n".join(z.read(n).decode("utf-8", "replace") for n in z.namelist() if re.search(pat, n))
        main = part(r"word/(document|header|footer)\d*\.xml$|xl/sharedStrings\.xml$|xl/worksheets/")
        style = part(r"word/(document|styles)\.xml$|xl/styles\.xml$")
    paras = [re.sub(r"<[^>]+>", "", p) for p in re.findall(r"<(?:w:p|si|is)\b.*?</(?:w:p|si|is)>", main, re.S)]
    words(r, [p.strip() for p in paras if p.strip()])
    fills = {f.upper()[-6:] for f in re.findall(r'w:shd [^>]*w:fill="([0-9A-Fa-f]{6})"', main) + re.findall(r'<patternFill patternType="solid">\s*<fgColor rgb="([0-9A-Fa-f]{8})"', style)}
    hue = {round(hsv(c)[0] / 30) % 12 for c in (parse_color("#" + f) for f in fills) if hsv(c)[1] > .12 and not r.ours(c)}
    if len(hue) > 2:
        r.add("rainbow", f"cells or paragraphs filled in {len(hue)} different hues", "one pale header tint; colour only the exceptions")
    fonts = {f for f in re.findall(r'w:ascii="([^"]+)"', style) + re.findall(r'<font>.*?<name val="([^"]+)"', style, re.S)}
    if len(fonts) > 3:
        r.add("fonts", f"{len(fonts)} fonts ({', '.join(sorted(fonts)[:4])})", "one, or a heading and a body font")


def picture(r: Report, path: str) -> None:
    from PIL import Image
    im = Image.open(path).convert("RGB")
    im.thumbnail((400, 400))
    px = list(im.getdata())
    hue = Counter(int(h // 30) for h, s, v in (hsv(tuple(c / 255 for c in p)) for p in px) if s > .3 and v > .25)
    many = [k for k, c in hue.items() if c / len(px) >= .005]
    if len(many) > 5:
        r.add("rainbow", f"{len(many)} different hues in the chart", "a quiet tone for context and one colour for the point; one hue per entity only when all must be told apart, five at most")


def check(path: str, brand=None, keep=()) -> Report:
    r, ext = Report(brand, keep), os.path.splitext(path)[1].lower()
    if ext in (".html", ".htm", ".svg"):
        with open(path, encoding="utf-8") as f:
            markup(r, f.read())
    elif ext == ".pptx":
        deck(r, path)
    elif ext in (".docx", ".xlsx"):
        office(r, path)
    elif ext == ".pdf":
        from pypdf import PdfReader
        words(r, [ln for p in PdfReader(path).pages for ln in (p.extract_text() or "").splitlines() if ln.strip()])
    elif ext in (".png", ".jpg", ".jpeg", ".webp"):
        picture(r, path)
    else:
        raise SystemExit(f"slop_check can't read {ext or path}")
    return r


def show(r: Report) -> bool:
    """Print the findings; True when they stack up."""
    for name, (what, fix, whole) in r.found.items():
        print(f"{'LOOK ' if whole else 'TELL '} {name}: {what}. Instead: {fix}.")
    n = r.count()
    bad = n >= STACK or any(w for _, _, w in r.found.values())
    print(f"{n} tell{'' if n == 1 else 's'}" + (" (those about the same boxes count once)" if n < len(r.found) else "") + (": they add up to a generated look. Fix them, most visible first" if bad else
                                              ": fine if you'd defend it" if n else ": nothing that reads as generated"))
    return bad


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--brand", help="the brand's own colours, #RRGGBB, comma separated")
    ap.add_argument("--keep", default="", help="tells kept on purpose, comma separated")
    a = ap.parse_args()
    sys.exit(1 if show(check(a.file, a.brand, [k.strip() for k in a.keep.split(",") if k.strip()])) else 0)
