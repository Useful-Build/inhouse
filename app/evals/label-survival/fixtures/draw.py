"""Draws the invented products' photos and masks beside this file. The committed pictures are what the eval uses: draw them
again only to change a product, on a Mac (its own fonts), then run the plan (README.md), which reads every label back.

    uv run --with pillow==12.0.0 --with numpy==2.3.5 evals/label-survival/fixtures/draw.py
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
PRODUCTS = {p["id"]: p for p in json.loads((HERE.parent / "products.json").read_text())}
SIZE = 1200
S = 2  # drawn at twice the size, then brought down
EXTRA = "/System/Library/Fonts/Supplemental/"
FONTS = {"serif": EXTRA + "Georgia Bold.ttf", "text": EXTRA + "Georgia.ttf", "wide": EXTRA + "Verdana Bold.ttf",
         "plain": EXTRA + "Verdana.ttf", "round": EXTRA + "Arial Rounded Bold.ttf", "small": EXTRA + "Arial.ttf"}
CREAM, INK, GOLD = (243, 235, 217), (38, 34, 30), (222, 184, 98)


def font(name, size):
    return ImageFont.truetype(FONTS[name], size)


def fitted(d, text, name, size, width):
    while d.textlength(text, font=font(name, size)) > width:
        size -= 1
    return font(name, size)


def wave(d, box, colour):
    x, y, r = box
    d.ellipse([x - r, y - r, x + r, y + r], outline=colour, width=r // 9)
    for k in (-1, 0, 1):
        pts = [(x - r * .62 + i * r * 1.24 / 40, y + k * r * .36 + math.sin(i / 40 * 4 * math.pi) * r * .11) for i in range(41)]
        d.line(pts, fill=colour, width=r // 9, joint="curve")


def leaf(d, box, colour):
    x, y, r = box
    side = [(x + math.sin(t / 30 * math.pi) * r * .55, y - r + t / 30 * 2 * r) for t in range(31)]
    d.polygon(side + [(2 * x - a, b) for a, b in reversed(side)], fill=colour)
    d.line([(x, y - r * .6), (x, y + r * 1.25)], fill=(24, 60, 44), width=r // 10)


def sun(d, box, colour):
    x, y, r = box
    d.pieslice([x - r * .55, y - r * .2, x + r * .55, y + r * .9], 180, 360, fill=colour)
    for k in range(5):
        a = math.pi * (k + .5) / 5
        d.line([(x - math.cos(a) * r * .72, y + r * .35 - math.sin(a) * r * .72), (x - math.cos(a) * r * 1.1, y + r * .35 - math.sin(a) * r * 1.1)], fill=colour, width=r // 7)


def drop(d, box, colour):
    x, y, r = box
    d.polygon([(x, y - r), (x - r * .6, y + r * .15), (x + r * .6, y + r * .15)], fill=colour)
    d.ellipse([x - r * .66, y - r * .3, x + r * .66, y + r], fill=colour)
    d.ellipse([x - r * .2, y + r * .2, x + r * .2, y + r * .6], fill=(255, 255, 255))


def cells(d, box, colour):
    x, y, r = box
    for cx, cy in ((x - r * .52, y + r * .35), (x + r * .52, y + r * .35), (x, y - r * .5)):
        d.regular_polygon((cx, cy, r * .5), 6, rotation=30, fill=colour)


def quill(d, box, colour):
    x, y, r = box
    d.polygon([(x + r * .9, y - r), (x - r * .1, y - r * .75), (x - r * .55, y + r * .35), (x + r * .3, y + r * .1)], fill=colour)
    d.line([(x + r * .75, y - r * .85), (x - r * .95, y + r)], fill=colour, width=r // 8)


def label(product, w, h, ground, ink, logo, mark, fonts, sizes, band=None):
    """A flat label: the logo, then the product's lines from the top down."""
    img = Image.new("RGB", (w, h), ground)
    d = ImageDraw.Draw(img)
    if band:
        d.rectangle([0, h * band[0], w, h * band[1]], fill=band[2])
    r = int(h * .085)
    logo(d, (w // 2, int(h * .15), r), mark)
    lines = product["lines"]
    top, step = h * .36, h * .59 / len(lines)
    for i, line in enumerate(lines):
        f = fitted(d, line, fonts[min(i, len(fonts) - 1)], int(h * sizes[min(i, len(sizes) - 1)]), w * .66)
        d.text((w / 2, top + i * step), line, font=f, fill=ink, anchor="mm")
    return img


# A round face shows its middle this much wider than it's drawn, so its label is drawn this much wider to start with.
BEND = math.radians(75) / math.sin(math.radians(75))


def shade(img, round_side, light=-.35):
    """Bends a flat face round a cylinder, seen from the front, and lights it from the left."""
    w, h = img.size
    u = (np.arange(w) + .5) / w * 2 - 1
    if round_side:
        # The face covers the front 150 degrees, so little of it is lost at the edges.
        a = np.arcsin(u * math.sin(math.radians(75)))
        src = np.clip(((a / math.radians(75) + 1) / 2 * w).astype(int), 0, w - 1)
        bright = .42 + .68 * np.clip(np.cos(a - light), 0, 1) ** .8
        gloss = 46 * np.exp(-((u + .55) / .07) ** 2)
    else:
        src, bright, gloss = np.arange(w), 1.03 - .1 * (u + 1) / 2, np.zeros(w)
    px = np.asarray(img).astype(float)[:, src]
    return Image.fromarray(np.clip(px * bright[None, :, None] + gloss[None, :, None], 0, 255).astype("uint8"))


class Scene:
    def __init__(self):
        n = SIZE * S
        y, x = np.mgrid[0:n, 0:n] / n
        wall = 226 - 20 * x - 8 * y
        floor = 212 - 16 * x + 14 * (y - .8)
        g = np.where(y < .74, wall, wall + (floor - wall) * np.clip((y - .74) / .1, 0, 1))
        self.img = Image.fromarray(np.stack([g, g * .985, g * .96], -1).astype("uint8"))
        self.mask = Image.new("L", (n, n), 0)

    def shadow(self, x0, x1, base):
        s = Image.new("L", self.img.size, 0)
        d = ImageDraw.Draw(s)
        w = x1 - x0
        d.ellipse([(x0 - w * .02) * S, (base - 26) * S, (x1 + w * .28) * S, (base + 30) * S], fill=150)
        dark = Image.new("RGB", self.img.size, (70, 62, 54))
        self.img.paste(dark, (0, 0), s.filter(ImageFilter.GaussianBlur(20 * S)))

    def lid(self, box, colour, curve):
        """A round lid with its top showing."""
        x0, y0, x1, _ = [int(v * S) for v in box]
        self.part(box, colour, curve=curve)
        top = [x0, y0 - curve * S, x1 - 1, y0 + curve * S]
        ImageDraw.Draw(self.img).ellipse(top, fill=tuple(int(c * 1.25) + 10 for c in colour))
        ImageDraw.Draw(self.mask).ellipse(top, fill=255)

    def part(self, box, face, round_side=True, radius=0, curve=0):
        """One part of a product: its face, bent and lit, in a box whose edges bow by `curve` when it's round."""
        x0, y0, x1, y1 = [int(v * S) for v in box]
        w, h, c = x1 - x0, y1 - y0, curve * S
        face = Image.new("RGB", (w, h), face) if isinstance(face, tuple) else face.resize((w, h), Image.LANCZOS)
        shape = Image.new("L", (w, h + c), 0)
        d = ImageDraw.Draw(shape)
        d.rounded_rectangle([0, 0, w - 1, h - 1], radius * S, fill=255)
        px = np.asarray(shade(face, round_side))
        if c:
            # Each column sinks with the curve, as a ring round a cylinder does when it's seen from a little above.
            u = (np.arange(w) + .5) / w * 2 - 1
            sink = (np.sqrt(1 - u ** 2) * c).astype(int)
            out, cut = np.zeros((h + c, w, 3), "uint8"), np.zeros((h + c, w), "uint8")
            flat = np.asarray(shape)[:h]
            for i, k in enumerate(sink):
                out[k:k + h, i], cut[k:k + h, i] = px[:, i], flat[:, i]
            px, shape = out, Image.fromarray(cut)
        self.img.paste(Image.fromarray(px), (x0, y0), shape)
        whole = Image.new("L", self.mask.size, 0)
        whole.paste(shape, (x0, y0))
        self.mask = ImageChops.lighter(self.mask, whole)

    def save(self, name):
        out = self.img.resize((SIZE, SIZE), Image.LANCZOS)
        grain = np.random.default_rng(1903).normal(0, 1.6, (SIZE, SIZE, 1))
        Image.fromarray(np.clip(np.asarray(out) + grain, 0, 255).astype("uint8")).save(HERE / f"{name}.jpg", quality=92)
        # As keep.py makes one: black is kept, a little inside the outline, and white may be painted.
        kept = self.mask.resize((SIZE, SIZE), Image.LANCZOS).point(lambda v: 255 if v > 127 else 0).filter(ImageFilter.MinFilter(5))
        ImageChops.invert(kept).convert("1").save(HERE / f"{name}-mask.png", optimize=True)


def wash(p):
    s = Scene()
    s.shadow(410, 790, 1070)
    s.part((585, 175, 615, 330), (30, 30, 32))
    s.part((470, 150, 640, 190), (34, 34, 36), radius=16)
    s.part((410, 360, 790, 1045), (122, 66, 22), radius=60, curve=22)
    s.part((535, 300, 665, 386), (30, 30, 32), radius=8)
    s.part((412, 500, 788, 960), label(p, int(900 * BEND), 1100, CREAM, INK, wave, (32, 92, 104), ["serif", "text", "wide", "small"], [.092, .078, .05, .056, .054]), curve=20)
    return s


def tea(p):
    green = (24, 74, 54)
    s = Scene()
    s.shadow(360, 840, 1060)
    s.part((360, 380, 840, 1035), label(p, int(1050 * BEND), 1440, green, GOLD, leaf, GOLD, ["serif", "text", "wide", "small"], [.075, .064, .04, .046, .046]), curve=26)
    s.lid((350, 290, 850, 400), (30, 88, 64), curve=26)
    s.lid((390, 235, 810, 292), (34, 96, 70), curve=22)
    return s


def coffee(p):
    s = Scene()
    s.shadow(340, 860, 1080)
    s.part((340, 250, 860, 1085), (186, 88, 54), round_side=False, radius=26)
    s.part((330, 170, 870, 262), (160, 72, 43), round_side=False, radius=8)
    s.part((410, 370, 790, 960), label(p, 900, 1400, CREAM, INK, sun, (206, 92, 40), ["wide", "serif", "round", "plain"], [.085, .058, .04, .04, .05]), round_side=False)
    return s


def balm(p):
    blue = (24, 66, 170)
    s = Scene()
    s.shadow(280, 920, 1000)
    s.part((280, 520, 920, 965), label(p, int(1500 * BEND), 1040, (246, 246, 243), blue, drop, blue, ["round", "plain", "wide", "small"], [.125, .085, .058, .072]), radius=30, curve=30)
    s.lid((265, 370, 935, 530), blue, curve=30)
    return s


def honey(p):
    s = Scene()
    s.shadow(355, 845, 1060)
    s.part((355, 330, 845, 1035), (104, 44, 10), radius=54, curve=24)
    s.part((357, 440, 843, 960), label(p, int(1150 * BEND), 1230, (240, 192, 44), INK, cells, INK, ["wide", "serif", "round", "small"], [.08, .078, .05, .06, .06]), curve=24)
    s.lid((375, 215, 825, 340), (32, 30, 30), curve=22)
    return s


def candle(p):
    navy, orange = (22, 34, 78), (240, 128, 40)
    s = Scene()
    s.shadow(390, 850, 1085)
    s.part((390, 160, 780, 1085), label(p, 900, 2130, navy, (246, 240, 226), quill, orange, ["serif", "text", "wide", "plain"], [.052, .043, .032, .032, .034], band=(.265, .285, orange)), round_side=False)
    s.part((780, 160, 850, 1085), (12, 20, 50), round_side=False)
    return s


for draw in (wash, tea, coffee, balm, honey, candle):
    draw(PRODUCTS[draw.__name__]).save(draw.__name__)
    print(draw.__name__)
