#!/usr/bin/env python3
"""Keep a real product's own pixels in a picture, and check what eyes miss.

Start from a cut-out: the transparent picture remove_background returns. Each command prints what it did, and stops
with exit 1 and the reason when the result can't be trusted.

  upright PHOTO OUT                      a copy of a photo stored turned or in another colour space, for every later step
  facts   IMAGE                          size, AI label, real transparency, pure white border, how full the frame is
  trim    CUTOUT OUT                     the cut-out cropped to the product, for a page or a slide
  place   CUTOUT GROUND OUT              the product onto GROUND: a picture, or a plain ground such as 2000x2000
          [--at X Y] [--fit F]           (white) or 1152x1440:#808080. --at: centre across and base down, as
          [--shadow S] [--mask MASK]     fractions. --fit: its share of the frame. --mask: also write the FLUX mask
  mask    CUTOUT OUT [--like PHOTO]      the FLUX mask for the photo the cut-out came from: product black, rest white
  kept    BEFORE AFTER MASK              did a masked edit leave every black pixel as it was? Judged tile by tile
  restore CUTOUT EDITED OUT              the real product back over an edit of its own photo
  side    A B OUT [--a L T R B] [--b ..] one detail of two pictures at one height, to compare a label (boxes as fractions)
  resize  IMAGE OUT WxH [--focus X Y]    crop and resize to exact pixels

OUT is .png or .jpg. Pictures are read upright and in sRGB. Pillow drops the AI label on every save, so each
command carries over the one it finds or writes the one that fits; --label generated (a model made all of it),
composite (a real product in a made scene) or none (a real photo) overrides it.
"""
import argparse
import io
import re
import sys

import numpy as np
from PIL import Image, ImageChops, ImageCms, ImageDraw, ImageFilter, ImageOps
from PIL.PngImagePlugin import PngInfo

LABELS = {"generated": "trainedAlgorithmicMedia", "composite": "compositeSynthetic", "none": None}
SOLID = 250  # alpha from here up is the product itself; below it, an edge or something see-through
REACH, STRETCH = 10, 12  # restore, at its small size: how far a product may have moved, and the half-width of a stretch of outline


def stop(why):
    print("STOP " + why)
    sys.exit(1)


def opened(path):
    """The file as it is stored: not turned, colours not converted. What the server and the models read."""
    try:
        im = Image.open(path)
        im.load()
    except (OSError, SyntaxError, ValueError) as e:
        stop(f"{path} can't be opened as a picture: {e}")
    return im


def stored_turned(im):
    """Whether a tag in the file says to show it turned or mirrored. Tools that ignore the tag see another picture."""
    return im.getexif().get(0x0112, 1) not in (1, None)


def other_colours(im):
    """The name of the file's colour profile when it isn't sRGB, else None."""
    icc = im.info.get("icc_profile")
    if not icc:
        return None
    try:
        name = ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(icc))).strip()
    except (ImageCms.PyCMSError, OSError, ImportError) as e:
        stop(f"the picture's colour profile can't be read: {e}")
    return None if "srgb" in name.lower() else name or "an unnamed profile"


def load(path):
    """A picture upright and in sRGB, with the AI label it came with as .label."""
    raw = opened(path)
    im = ImageOps.exif_transpose(raw)
    if im.mode in ("P", "PA", "LA"):
        im = im.convert("RGBA")
    name = other_colours(raw)
    if name and im.mode in ("RGB", "RGBA"):  # the same colours as sRGB numbers: saved without the profile, they would shift
        try:
            rgb = ImageCms.profileToProfile(im.convert("RGB"), ImageCms.ImageCmsProfile(io.BytesIO(raw.info["icc_profile"])),
                                            ImageCms.createProfile("sRGB"), outputMode="RGB")
        except (ImageCms.PyCMSError, OSError, ImportError) as e:
            stop(f"{path} is in {name} and can't be converted to sRGB here: {e}")
        if im.mode == "RGBA":
            rgb.putalpha(im.getchannel("A"))
        rgb.info.pop("icc_profile", None)
        im = rgb
        print(f"NOTE {path}: colours converted from {name} to sRGB")
    im.label = label_of(raw)
    return im


def label_of(im):
    """The AI label inside a file (its IPTC digital source type), or None."""
    found = [im.info.get("XML:com.adobe.xmp"), im.info.get("xmp")] + [c for k, c in getattr(im, "applist", []) if k == "APP1"]
    for raw in found:
        m = re.search(rb"digitalsourcetype/(\w+)", raw.encode() if isinstance(raw, str) else raw or b"")
        if m:
            return m.group(1).decode()
    return None


def save(im, out, label):
    """Writes OUT with the AI label inside, and reads it back to be sure."""
    xmp = ('<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">'
           '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" '
           'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" '
           f'Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/{label}"/>'
           '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>')
    if out.lower().endswith(".png"):
        tag = PngInfo()
        if label:
            tag.add_itxt("XML:com.adobe.xmp", xmp)
        im.save(out, pnginfo=tag)
    elif out.lower().endswith((".jpg", ".jpeg")):
        if "A" in im.getbands() and im.getchannel("A").getextrema()[0] < 255:
            stop(f"{out}: the picture is transparent, and a .jpg would turn that black. Save it as .png")
        b = io.BytesIO()
        im.convert("RGB").save(b, "JPEG", quality=92, subsampling=0)
        data = b.getvalue()
        if label:  # Pillow 9.4 can't write XMP to a JPEG, so the segment goes in by hand, after the JFIF header
            seg = b"http://ns.adobe.com/xap/1.0/\x00" + xmp.encode()
            at = 4 + int.from_bytes(data[4:6], "big") if data[2:4] == b"\xff\xe0" else 2
            data = data[:at] + b"\xff\xe1" + (len(seg) + 2).to_bytes(2, "big") + seg + data[at:]
        with open(out, "wb") as f:
            f.write(data)
    else:
        stop(f"{out}: save as .png or .jpg")
    with Image.open(out) as back:
        if label_of(back) != label:
            stop(f"{out} was written without its AI label")
    print(f"saved {out}  {im.width}x{im.height}  AI label: {label or 'none'}")


def cutout(path):
    """A cut-out as RGBA. Stops on a picture that isn't one."""
    raw = load(path)
    im = raw.convert("RGBA")
    im.label = raw.label
    a = np.asarray(im.getchannel("A"))
    product, partly = (a >= SOLID).mean(), ((a > 8) & (a < SOLID)).mean()
    if a.min() > 8 or product + partly > .97:
        stop(f"{path} has no transparent background: run remove_background on the photo and pass its cut-out")
    if product + partly < .002:
        stop(f"{path} is empty: the cut-out found no product")
    if partly > .25 * (product + partly):
        print("WARN much of this cut-out is see-through (glass, liquid, mesh): those parts take the new background's "
              "colour, and a mask doesn't lock them. Look at them closely.")
    box = im.getchannel("A").point(lambda v: 255 * (v > 127)).getbbox()
    if box[0] == 0 or box[1] == 0 or box[2] == im.width or box[3] == im.height:
        print("WARN the product touches the frame's edge: the photo cropped it, so it can't stand free in a new scene")
    return im


def carried(a, im):
    """The label to save with: --label, else the one the cut-out came with."""
    if a.label:
        return LABELS[a.label]
    if im.label:
        return im.label
    print("NOTE no AI label in the cut-out: right for a real photo. If a model drew this object, add --label generated")
    return None


def shrink(alpha, px):
    """An alpha pulled in by `px` pixels all round, at the frame's edge too."""
    return ImageOps.expand(alpha, px + 1, 0).filter(ImageFilter.MinFilter(2 * px + 1)).crop((px + 1, px + 1, alpha.width + px + 1, alpha.height + px + 1))


def choke(im):
    """The cut-out pulled in by a pixel, so the old background's colour in its edge doesn't come along as a rim."""
    im.putalpha(shrink(im.getchannel("A"), 1))
    return im


def locked(alpha, inset):
    """A mask from an alpha: black inside the product, white elsewhere, with a thin soft edge. The black stops
    `inset` pixels inside the outline, so the model repaints the edge and joins it to the new scene."""
    hard = ImageChops.invert(shrink(alpha.point(lambda v: 255 * (v >= SOLID)), inset))
    return ImageChops.lighter(hard, hard.filter(ImageFilter.GaussianBlur(1)))


def write_mask(m, out):
    if not out.lower().endswith(".png"):
        stop(f"{out}: a mask is a .png")
    m.save(out)
    black = (np.asarray(m) == 0).mean()
    if black < .002:
        stop("the mask has no black: the product is too small or too see-through to lock")
    print(f"mask {out}  {m.width}x{m.height}  {m.width * m.height / 1e6:.1f} megapixels  product black over {black:.0%} of the frame")


def ground(spec):
    m = re.fullmatch(r"(\d+)x(\d+)(?::(#[0-9a-fA-F]{6}))?", spec)
    if m:
        return Image.new("RGB", (int(m[1]), int(m[2])), m[3] or "#ffffff"), True
    return load(spec).convert("RGB"), False


def place(a):
    im = cutout(a.cutout)
    scene, plain = ground(a.ground)
    label = carried(a, im) if plain or a.label else LABELS["composite"]  # in a scene, whatever the cut-out is, it's a composite
    im = choke(im.crop(im.getchannel("A").point(lambda v: 255 * (v > 127)).getbbox()))
    k = a.fit * min(scene.width / im.width, scene.height / im.height)
    if k > 1.15:
        print(f"WARN the product is enlarged {k:.1f}x and will look soft: use a larger photo, a smaller ground or a smaller --fit")
    im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    x, y = round(a.at[0] * scene.width - im.width / 2), round(a.at[1] * scene.height - im.height)
    if x < 0 or y < 0 or x + im.width > scene.width or y + im.height > scene.height:
        stop("the product would leave the frame: lower --fit or move --at")
    if a.shadow:  # a plain contact shadow under the base; for real cast shadows use a mask and let the model draw them
        h, cy = im.width * .09, y + im.height
        s = Image.new("L", scene.size, 255)
        ImageDraw.Draw(s).ellipse((x - im.width * .02, cy - h * .7, x + im.width * 1.02, cy + h * .5), fill=round(255 * (1 - a.shadow)))
        scene = ImageChops.multiply(scene, Image.merge("RGB", [s.filter(ImageFilter.GaussianBlur(h * .35))] * 3))
    scene.paste(im, (x, y), im)
    save(scene, a.out, label)
    if a.mask:
        m = Image.new("L", scene.size, 255)
        m.paste(locked(im.getchannel("A"), a.inset), (x, y))
        write_mask(m, a.mask)


def mask(a):
    alpha = cutout(a.cutout).getchannel("A")
    if a.like:
        photo = opened(a.like)
        if stored_turned(photo):
            stop(f"{a.like} is stored turned, and the server reads it unturned, so no mask would fit it. Run: keep.py upright {a.like} outputs/<name>.jpg "
                 "and use that copy from the start: for remove_background, references, mask and kept.")
        if other_colours(photo):
            print(f"WARN {a.like} is in {other_colours(photo)}: a model's result may come back with shifted colours. keep.py upright makes an sRGB copy to use instead.")
        if abs(photo.width / photo.height - alpha.width / alpha.height) > .01:
            stop(f"the cut-out is {alpha.width}x{alpha.height} and the photo {photo.width}x{photo.height}: this cut-out isn't of that photo")
        if photo.size != alpha.size:
            alpha = alpha.resize(photo.size, Image.LANCZOS)
    write_mask(locked(alpha, a.inset), a.out)


def kept(a):
    before, after, m = opened(a.before), opened(a.after), opened(a.mask)  # as stored: the lock is on the file's own numbers
    if not before.size == after.size == m.size:
        stop(f"sizes differ (before {before.size}, after {after.size}, mask {m.size}): the edit didn't keep the picture's size, so nothing is locked")
    black = np.asarray(m.convert("L")) == 0
    if not black.any():
        stop("the mask has no black: nothing was locked")
    # A PNG reads the same everywhere, so nothing may differ. Two programs read one JPEG's brightness to within 4 of 255
    # and its colours, at edges, up to 20 apart (Pillow against macOS on one file), so a JPEG is judged on brightness.
    exact = before.format == "PNG"
    mode, level, spare = ("RGB", 0, 0) if exact else ("L", 8, 4)
    d = np.abs(np.asarray(before.convert(mode), dtype=np.int16) - np.asarray(after.convert(mode), dtype=np.int16)).reshape(*black.shape, -1).max(axis=2)
    bad = (d > level) & black
    # Judged in 16 px tiles: a changed letter is a tiny share of the product and most of its own tile.
    t, (h, w) = 16, bad.shape
    grid = np.zeros((-(-h // t) * t, -(-w // t) * t), bool)
    grid[:h, :w] = bad
    tiles = grid.reshape(grid.shape[0] // t, t, grid.shape[1] // t, t).sum(axis=(1, 3))
    jpeg = "" if exact else " The first reference is a JPEG, so this judged brightness only, and differences up to 8 of 255 pass: for an exact check, pass a PNG."
    if tiles.max() > spare:
        ty, tx = np.unravel_index(tiles.argmax(), tiles.shape)
        stop(f"the product was not kept: {int((tiles > spare).sum())} tiles of locked pixels changed, the worst at {(tx + .5) * t / w:.2f} across and "
             f"{(ty + .5) * t / h:.2f} down ({int(tiles.max())} pixels, by up to {int(d[black].max())} of 255). Look there with side. "
             "Put the real pixels back with restore or place, or say so." + jpeg)
    print(f"kept: {int(black.sum()):,} locked pixels, no tile changed." + jpeg)


def edges(g):
    gy, gx = np.gradient(g.astype(float))
    return np.hypot(gx, gy)


def window(a, r):
    """For every pixel, the sum of `a` over the square of 2r + 1 around it."""
    c = np.pad(a.astype(float), ((r + 1, r), (r + 1, r))).cumsum(0).cumsum(1)
    return c[2 * r + 1:, 2 * r + 1:] - c[:-2 * r - 1, 2 * r + 1:] - c[2 * r + 1:, :-2 * r - 1] + c[:-2 * r - 1, :-2 * r - 1]


def restore(a):
    im = cutout(a.cutout)
    edit = load(a.edited).convert("RGB")
    if abs(im.width / im.height - edit.width / edit.height) > .01:
        stop(f"the edit is {edit.width}x{edit.height} and the photo {im.width}x{im.height}: it changed the crop. Edit again and leave aspect out.")
    size = min(im.size, edit.size)
    im, edit = (i if i.size == size else i.resize(size, Image.LANCZOS) for i in (im, edit))
    # Is the product's outline in the edit where the cut-out has it? Looked for at a small size, a few pixels each way.
    n = 768 / max(size)
    small = [max(1, round(d * n)) for d in size]
    soft = ImageFilter.GaussianBlur(1.2)
    outline = edges(np.asarray(im.getchannel("A").resize(small, Image.BILINEAR).filter(soft)))
    drawn = np.max([edges(c) for c in np.moveaxis(np.asarray(edit.resize(small, Image.BILINEAR).filter(soft)), 2, 0)], axis=0)  # an edge in any colour
    ridge = outline > outline.max() * .5
    band = np.asarray(Image.fromarray((ridge * 255).astype("uint8")).filter(ImageFilter.MaxFilter(5))) > 0
    with np.errstate(invalid="ignore", divide="ignore"):
        score, dx, dy = max((float(np.nan_to_num(np.corrcoef(outline[band], np.roll(drawn, (-y, -x), (0, 1))[band])[0, 1])), x, y)
                            for x in range(-REACH, REACH + 1) for y in range(-REACH, REACH + 1))
    # Does the outline sit on an edge at all? On one, the edit changes more within two pixels of it than in the patch
    # around it. Inside a product drawn larger, or on a bare scene, it changes no more there than nearby.
    there = np.roll(drawn, (-dy, -dx), (0, 1))
    sits = float(np.median(window(there, 2)[ridge] / 25 / (window(there, 7)[ridge] / 225 + there.max() / 1000 + 1e-9)))
    # The whole outline can match while a stretch of it doesn't: a cap drawn wider, a product drawn a little larger.
    # What the model drew there would show beside the real product. So every stretch must have an edge within two
    # pixels of it, at least a quarter as strong as the outline's usual edge in this edit.
    there = np.asarray(Image.fromarray((there / max(there.max(), 1e-9) * 255).astype("uint8")).filter(ImageFilter.MaxFilter(5)))
    lost = ridge & (there < .25 * np.median(there[ridge]))
    found = 1 - lost.sum() / ridge.sum()
    print(f"{found:.0%} of the outline found in the edit (match {score:.2f}, edge {sits:.1f}), moved {round(dx / n)}, {round(dy / n)} px")
    if score < .15 or sits < 1.5 or found < .6 or max(abs(dx), abs(dy)) == REACH:
        stop("the product's outline isn't in the edit where the photo has it: it was moved far, removed or redrawn in another shape. "
             "Edit again from the photo and say it keeps its position and size, or use a FLUX mask.")
    lost_near, ridge_near = window(lost, STRETCH), window(ridge, STRETCH)
    gone = (lost_near >= 40) & (lost_near > .6 * ridge_near)
    if gone.any():
        y, x = np.unravel_index((lost_near * gone).argmax(), gone.shape)
        stop(f"a stretch of the product's outline isn't in the edit, around {x / small[0]:.2f} across and {y / small[1]:.2f} down: there the model resized, moved or "
             "redrew the product, or the background has the product's own tone. What it drew would show beside the real product. "
             "Edit again from the photo and say it keeps its position and size, or use a FLUX mask.")
    im = choke(im)
    edit.paste(im, (round(dx / n), round(dy / n)), im)
    save(edit, a.out, LABELS[a.label or "composite"])
    print("Now open it and look along the outline: anything the model drew wider than the real product still shows.")


def trim(a):
    im = cutout(a.cutout)
    label = carried(a, im)
    im = choke(im)
    box = im.getchannel("A").getbbox()
    pad = round(.03 * max(box[2] - box[0], box[3] - box[1]))
    if not a.out.lower().endswith(".png"):
        stop(f"{a.out}: a cut-out is a .png")
    save(im.crop((max(0, box[0] - pad), max(0, box[1] - pad), min(im.width, box[2] + pad), min(im.height, box[3] + pad))), a.out, label)


def side(a):
    parts = []
    for path, box in ((a.a_path, a.a), (a.b_path, a.b)):
        im = load(path).convert("RGB")
        part = im.crop([round(f * d) for f, d in zip(box, im.size * 2)])
        parts.append(part.resize((max(1, round(part.width * 900 / part.height)), 900), Image.LANCZOS))
    out = Image.new("RGB", (parts[0].width + parts[1].width + 20, 900), "red")
    out.paste(parts[0], (0, 0))
    out.paste(parts[1], (parts[0].width + 20, 0))
    out.save(a.out)
    print(f"saved {a.out}: {a.a_path} on the left, {a.b_path} on the right")


def resize(a):
    im = load(a.image)
    size = re.fullmatch(r"(\d+)x(\d+)", a.size)
    if not size:
        stop(f"{a.size} isn't a size: write it as 1200x628")
    w, h = int(size[1]), int(size[2])
    k = max(w / im.width, h / im.height)
    if k > 1.15:
        print(f"WARN enlarged {k:.1f}x: it will look soft. Make the picture again at a larger size instead.")
    label = im.label if (a.label or "keep") == "keep" else LABELS[a.label]
    if (a.label or "keep") == "keep" and label is None:
        print("WARN no AI label was found in the picture. If a model made any of it, run again with --label generated or --label composite.")
    save(ImageOps.fit(im.convert("RGBA" if "A" in im.getbands() else "RGB"), (w, h), Image.LANCZOS, centering=tuple(a.focus)), a.out, label)


def upright(a):
    raw = opened(a.photo)
    if not stored_turned(raw) and not other_colours(raw):
        print(f"{a.photo} is upright and in sRGB already: use it as it is. Nothing written.")
        return
    im = load(a.photo)
    save(im, a.out, im.label)
    print(f"Use {a.out} in place of {a.photo} from here on: for remove_background, references, mask and kept.")


def facts(a):
    im = load(a.image)
    w, h = im.size
    print(f"{a.image}  {w}x{h}  {w * h / 1e6:.1f} megapixels  {im.mode}")
    if stored_turned(opened(a.image)):
        print("stored turned: the server and the models read it unturned. Run keep.py upright and use the copy.")
    print(f"AI label: {im.label or 'none found (a C2PA signature is not read here)'}")
    box = None
    if "A" in im.getbands():
        al = np.asarray(im.getchannel("A"))
        if al.min() > 8:
            print("transparency: FAKE. The file has an alpha channel, but every pixel is solid.")
        else:
            print(f"transparency: real. {(al <= 8).mean():.0%} of the pixels are clear, {((al > 8) & (al < SOLID)).mean():.0%} partly.")
            box = im.getchannel("A").point(lambda v: 255 * (v > 127)).getbbox()
    else:
        print("transparency: none")
        px = np.asarray(im.convert("RGB")).astype(int)
        rim = np.concatenate([px[:2].reshape(-1, 3), px[-2:].reshape(-1, 3), px[:, :2].reshape(-1, 3), px[:, -2:].reshape(-1, 3)])
        off = (rim != 255).any(axis=1)
        if not off.any():
            print("border: pure white (255) all round")
        else:
            print(f"border: not pure white. {off.mean():.0%} of its pixels differ, for one " + "#%02X%02X%02X" % tuple(rim[off][0]))
        if rim.min() >= 240:
            box = Image.fromarray(((255 - px.min(axis=2) > 12) * 255).astype("uint8")).getbbox()
    if box:
        print(f"the subject fills {(box[2] - box[0]) / w:.0%} of the width and {(box[3] - box[1]) / h:.0%} of the height")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def command(fn, *names, label=()):
        c = sub.add_parser(fn.__name__)
        for n in names:
            c.add_argument(n)
        if label:
            c.add_argument("--label", choices=label)
        c.set_defaults(run=fn)
        return c

    box = dict(nargs=4, type=float, default=[0, 0, 1, 1], metavar=("L", "T", "R", "B"))
    command(upright, "photo", "out")
    command(facts, "image")
    command(trim, "cutout", "out", label=[*LABELS])
    c = command(place, "cutout", "ground", "out", label=[*LABELS])
    c.add_argument("--at", nargs=2, type=float, default=[.5, .9], metavar=("X", "Y"))
    c.add_argument("--fit", type=float, default=.6)
    c.add_argument("--shadow", type=float, default=0)
    c.add_argument("--mask")
    c.add_argument("--inset", type=int, default=2)
    c = command(mask, "cutout", "out")
    c.add_argument("--like")
    c.add_argument("--inset", type=int, default=2)
    command(kept, "before", "after", "mask")
    command(restore, "cutout", "edited", "out", label=[*LABELS])
    c = command(side, "a_path", "b_path", "out")
    c.add_argument("--a", **box)
    c.add_argument("--b", **box)
    c = command(resize, "image", "out", "size", label=[*LABELS, "keep"])
    c.add_argument("--focus", nargs=2, type=float, default=[.5, .5], metavar=("X", "Y"))
    a = p.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
