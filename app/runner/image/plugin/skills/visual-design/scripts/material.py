"""Draws the thing a page or deck is about, when nobody attached a photo: cloth, paper, wood or glaze in its real colour,
cut to the product's shape, with a soft shadow. For a launch page, a pitch, a gallery.

    from material import surface, cut, uri
    glaze = surface("#3E6B73", 900, 900, "glaze")
    vase = cut(glaze, [(.35, 0), (.65, 0), (.8, 1), (.2, 1)], bow=-.06)     # corners as fractions of the sheet
    page  = f'<img alt="Blue-green vase" src="{uri(vase, 560)}">'
    vase.save(path)                                                # or place it on a slide

It is a drawing: say so when you hand the file over, and offer to swap in real photos. Never pass it off as one.
"""
from __future__ import annotations

import base64
import io

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def _noise(rng, h, w, cell_y, cell_x):
    """Smooth random relief, -1..1, with features about cell px in size."""
    small = rng.random((max(2, int(h / cell_y) + 2), max(2, int(w / cell_x) + 2))).astype("float32")
    im = Image.fromarray((small * 255).astype("uint8")).resize((w, h), Image.BICUBIC)
    return np.asarray(im, "float32") / 127.5 - 1


def surface(color: str, w: int, h: int, kind: str = "cloth", *, folds: float = 0, seed: int = 1) -> Image.Image:
    """A lit sheet of material. kind: "cloth" (woven, creased), "paper", "wood" (grain runs across) or "glaze" (smooth, one
    soft highlight). folds: hanging folds across the width, 0 for something lying flat or stretched."""
    rng = np.random.default_rng(seed)
    base = np.array([int(color.lstrip("#")[i:i + 2], 16) for i in (0, 2, 4)], "float32") / 255
    y, x = np.mgrid[0:h, 0:w].astype("float32")
    light = 1 + 0.05 * (1 - (x / w + y / h))                       # one light, upper left
    if kind == "cloth":
        # threads vary in thickness along their run: slubs are what make linen read as linen
        weft, warp = _noise(rng, h, w, 2, 70), _noise(rng, h, w, 70, 2)
        light += 0.055 * weft + 0.055 * warp
        relief = _noise(rng, h, w, 90, 150) + 0.6 * _noise(rng, h, w, 34, 60)
        gy, gx = np.gradient(relief)
        light += np.clip(-(gx + gy) * 2.6, -0.12, 0.12)
    elif kind == "wood":
        bend = _noise(rng, h, w, 120, 500) * 14
        rings = np.sin((y + bend) / 7 + 3 * _noise(rng, h, w, 60, 600))
        light += 0.06 * rings + 0.05 * _noise(rng, h, w, 2, 90)
    elif kind == "paper":
        light += 0.018 * _noise(rng, h, w, 3, 3) + 0.02 * _noise(rng, h, w, 60, 60)
    elif kind == "glaze":
        light += 0.30 * np.exp(-(((x / w - .3) / .16) ** 2 + ((y / h - .28) / .30) ** 2)) - 0.22 * (x / w) ** 2
    else:
        raise ValueError("kind is cloth, paper, wood or glaze")
    if folds:
        phase = x / w * folds * 2 * np.pi + 0.7 * _noise(rng, h, w, h, w / max(1, folds))
        light += 0.15 * np.sin(phase) + 0.06 * np.sin(2.3 * phase + 1)
    light += 1 - light.mean()                                      # keep the colour you were given
    rgb = base * light[..., None]
    rgb += np.clip(light - 1.05, 0, 1)[..., None] * 0.35 * (1 - base)   # highlights lose colour, as they do on real things
    return Image.fromarray((np.clip(rgb, 0, 1) * 255).astype("uint8"))


def cut(sheet: Image.Image, shape: list | None = None, *, bow: float = 0, shadow: float = 0.28) -> Image.Image:
    """The sheet cut to a shape, on a clear ground with a soft shadow. shape: corners as fractions of the sheet, None for
    all of it. bow: how far each side curves in (.04, a cushion) or out (-.06, a pot); corners stay sharp. shadow: 0 for none."""
    w, h = sheet.size
    pts = [(a * w, b * h) for a, b in shape or [(0, 0), (1, 0), (1, 1), (0, 1)]]
    if bow:
        mid, out = np.mean(pts, axis=0), []
        for a, b in zip(pts, pts[1:] + pts[:1]):
            a, b = np.array(a), np.array(b)
            pull = (a + b) / 2 + (mid - (a + b) / 2) * bow * 4
            out += [tuple((1 - t) ** 2 * a + 2 * t * (1 - t) * pull + t * t * b) for t in np.linspace(0, 1, 24, endpoint=False)]
        pts = out
    mask = Image.new("L", (w * 2, h * 2), 0)
    ImageDraw.Draw(mask).polygon([(a * 2, b * 2) for a, b in pts], fill=255)
    mask = mask.resize((w, h), Image.LANCZOS)
    pad = round(max(w, h) * 0.05)
    out = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    if shadow:
        dark = Image.new("L", out.size, 0)
        dark.paste(mask.point(lambda v: int(v * shadow)), (pad + pad // 4, pad + pad // 2))
        out.putalpha(dark.filter(ImageFilter.GaussianBlur(pad / 3)))
    top = Image.new("RGBA", out.size, (0, 0, 0, 0))
    top.paste(sheet.convert("RGB"), (pad, pad), mask)
    return Image.alpha_composite(out, top)


def scene(w: int, h: int, ground: str, *things) -> Image.Image:
    """Things on one plain ground. things: (image, x, y, width) as fractions of the scene, painted in order."""
    out = Image.new("RGBA", (w, h), ground)
    for im, x, y, wide in things:
        tw = round(wide * w)
        im = im.convert("RGBA").resize((tw, round(im.height * tw / im.width)), Image.LANCZOS)
        out.alpha_composite(im, (max(0, round(x * w)), max(0, round(y * h))))
    return out.convert("RGB")


def uri(im: Image.Image, width: int | None = None, quality: int = 80) -> str:
    """The picture inside the page itself (a page can't load files). width: twice the size it is shown at, at most."""
    if width and im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    buf, clear = io.BytesIO(), im.mode == "RGBA"
    im.save(buf, "WEBP" if clear else "JPEG", quality=quality)
    return f"data:image/{'webp' if clear else 'jpeg'};base64,{base64.b64encode(buf.getvalue()).decode()}"
