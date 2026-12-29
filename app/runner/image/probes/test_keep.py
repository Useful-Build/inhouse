"""Tests for the images skill's scripts/keep.py on drawn pictures. No model is called.

run.ts runs them in the runner image, where keep.py's Python, Pillow and numpy are the agent's own. Anywhere else:
    python3 test_keep.py <path to keep.py>
Each case runs the command line as the agent would, with warnings as errors.
"""
import os
import re
import subprocess
import sys
import tempfile

import numpy as np
import PIL
from PIL import Image, ImageCms, ImageDraw, ImageFilter

KEEP = sys.argv[1]
T = tempfile.mkdtemp(prefix="keep-test-")
W, H = 1000, 1250
passed = []


def run(*args, ok=True):
    r = subprocess.run([sys.executable, "-W", "error", KEEP, *map(str, args)], capture_output=True, text=True)
    out = r.stdout + r.stderr
    assert "Traceback" not in out, out
    assert (r.returncode == 0) == ok, f"exit {r.returncode}, wanted {'0' if ok else '1'}: {out}"
    if not ok:
        assert out.startswith("STOP ") or "\nSTOP " in out, out
    return out


def p(name):
    return os.path.join(T, name)


def product(shift=(0, 0), scale=1.0, plain=False, see_through=False, cap=.35, text=None):
    """A bottle (amber body, black cap, cream label with dark lines) as RGBA, drawn at 3x and shrunk for soft edges."""
    big = Image.new("RGBA", (W * 3, H * 3), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    cx, base = (W / 2 + shift[0]) * 3, (H * .9 + shift[1]) * 3

    def box(l, t, r, b):  # in bottle units: x from -1 to 1, y from 0 (base) up to 1
        k = 300 * scale * 3
        return (cx + l * k, base - b * k * 2.6, cx + r * k, base - t * k * 2.6)

    d.rounded_rectangle(box(-1, 0, 1, .8), radius=90 * scale, fill=(176, 112, 40, 120 if see_through else 255))
    d.rectangle(box(-cap, .8, cap, 1), fill=(20, 20, 22, 255))
    if not plain:
        d.rectangle(box(-.8, .2, .8, .6), fill=(238, 230, 210, 255))
        for i in range(5):
            d.rectangle(box(-.6, .27 + i * .06, .6 - i * .15, .30 + i * .06), fill=(40, 36, 30, 255))
        if text:  # the label's small print, which a model can redraw: "wiped", or "changed" by one letter's worth
            d.rectangle(box(-.6, .215, -.2, .229), fill=(40, 36, 30, 255))
            if text == "changed":
                d.rectangle(box(-.34, .215, -.31, .24), fill=(40, 36, 30, 255))
    return big.resize((W, H), Image.LANCZOS)


def scene(seed=1, size=(W, H)):
    """A busy made-up background: a soft gradient, blocks and grain."""
    rng = np.random.default_rng(seed)
    y = np.linspace(0, 1, size[1])[:, None, None]
    a = np.ones((size[1], size[0], 3)) * (np.array([90, 120, 150]) * (1 - y) + np.array([200, 170, 130]) * y)
    im = Image.fromarray(np.clip(a + rng.normal(0, 6, a.shape), 0, 255).astype("uint8"))
    d = ImageDraw.Draw(im)
    for _ in range(14):
        x0, y0 = rng.integers(0, size[0] - 80), rng.integers(0, size[1] - 80)
        d.rectangle((x0, y0, x0 + rng.integers(30, 200), y0 + rng.integers(30, 200)), fill=tuple(int(v) for v in rng.integers(40, 220, 3)))
    return im.filter(ImageFilter.GaussianBlur(2))


def photo_of(prod, back):
    out = back.convert("RGB").copy()
    out.paste(prod, (0, 0), prod)
    return out


def cutout_of(photo, prod):
    """What remove_background returns: the photo's own pixels with the product's alpha."""
    c = photo.convert("RGBA")
    c.putalpha(prod.getchannel("A"))
    return c


def case(fn):
    fn()
    passed.append(fn.__name__)
    return fn


PROD = product()
STUDIO = Image.new("RGB", (W, H), (236, 236, 232))
PHOTO = photo_of(PROD, STUDIO)
PHOTO.save(p("photo.png"))
cutout_of(PHOTO, PROD).save(p("cutout.png"))
scene(1).save(p("scene.png"))


@case
def versions():
    assert sys.version_info[:2] == (3, 11) and PIL.__version__ == "9.4.0" and np.__version__ == "2.4.6", (sys.version, PIL.__version__, np.__version__)


@case
def facts_tell_real_transparency_from_fake():
    assert "transparency: real" in run("facts", p("cutout.png"))
    PHOTO.convert("RGBA").save(p("fake.png"))
    assert "transparency: FAKE" in run("facts", p("fake.png"))
    out = run("facts", p("photo.png"))
    assert "transparency: none" in out and "not pure white" in out and "#ECECE8" in out


@case
def a_picture_that_is_no_cutout_stops():
    assert "remove_background" in run("place", p("photo.png"), "800x800", p("x.png"), ok=False)
    Image.new("RGBA", (50, 50), (0, 0, 0, 0)).save(p("empty.png"))
    assert "empty" in run("trim", p("empty.png"), p("x.png"), ok=False)
    assert "can't be opened" in run("facts", KEEP, ok=False)


@case
def place_on_white_is_pure_white_and_fills_the_frame():
    out = run("place", p("cutout.png"), "2000x2000", p("white.png"), "--at", .5, .93, "--fit", .86)
    assert "AI label: none" in out and "NOTE no AI label in the cut-out" in out
    f = run("facts", p("white.png"))
    assert "pure white (255) all round" in f and "86% of the height" in f, f
    im = Image.open(p("white.png"))
    assert im.size == (2000, 2000) and im.mode == "RGB"
    assert max(abs(a - b) for a, b in zip(im.getpixel((1000, 1000)), (238, 230, 210))) <= 2  # the label's cream, kept


@case
def place_in_a_scene_labels_the_file_and_draws_a_shadow():
    out = run("place", p("cutout.png"), p("scene.png"), p("placed.jpg"), "--at", .6, .9, "--fit", .5, "--shadow", .4)
    assert "AI label: compositeSynthetic" in out
    assert "AI label: compositeSynthetic" in run("facts", p("placed.jpg"))
    raw = open(p("placed.jpg"), "rb").read()
    assert raw[2:4] == b"\xff\xe0" and b"\xff\xe1" in raw[:40], "XMP goes after the JFIF header"
    Image.open(p("placed.jpg")).load()
    run("place", p("cutout.png"), p("scene.png"), p("placed-bare.png"), "--at", .6, .9, "--fit", .5)
    a, b = (np.asarray(Image.open(p(n)).convert("L")).astype(int) for n in ("placed.jpg", "placed-bare.png"))
    under, far = (slice(1130, 1150), slice(420, 780)), (slice(0, 200), slice(0, 200))
    assert (b[under] - a[under]).mean() > 15 and abs((b[far] - a[far]).mean()) < 2, "darker under the base, the same far away"


@case
def the_choke_removes_the_old_background_rim():
    dark = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
    ImageDraw.Draw(dark).ellipse((60, 60, 240, 240), fill=(30, 30, 30, 255))
    soft = dark.filter(ImageFilter.GaussianBlur(1.2))
    cut = photo_of(soft, Image.new("RGB", (300, 300), "white")).convert("RGBA")
    cut.putalpha(soft.getchannel("A"))
    cut.save(p("disc.png"))
    run("place", p("disc.png"), "300x300:#000000", p("disc-on-black.png"), "--at", .5, .8, "--fit", .6)
    bare = Image.new("RGB", (300, 300), "black")
    bare.paste(cut, (0, 0), cut)
    assert np.asarray(Image.open(p("disc-on-black.png")).convert("L")).max() < np.asarray(bare.convert("L")).max() - 20


@case
def place_writes_a_mask_the_size_of_its_ground():
    out = run("place", p("cutout.png"), "1600x2000:#808080", p("canvas.png"), "--at", .62, .88, "--fit", .55, "--mask", p("canvas-mask.png"))
    assert "megapixels" in out
    m, c = Image.open(p("canvas-mask.png")), Image.open(p("canvas.png")).convert("RGB")
    assert m.mode == "L" and m.format == "PNG" and m.size == c.size == (1600, 2000)
    arr = np.asarray(m)
    assert arr[0, 0] == arr[-1, -1] == arr[1990, 992] == 255 and arr[1400, 992] == 0
    # No locked pixel holds any of the ground: on another ground's colour, each one is the same.
    run("place", p("cutout.png"), "1600x2000:#ff00ff", p("canvas-pink.png"), "--at", .62, .88, "--fit", .55)
    pink = np.asarray(Image.open(p("canvas-pink.png")).convert("RGB")).astype(int)
    assert np.abs(np.asarray(c).astype(int) - pink).max(axis=2)[arr == 0].max() == 0


@case
def mask_for_the_photo_itself():
    run("mask", p("cutout.png"), p("mask.png"), "--like", p("photo.png"))
    m = np.asarray(Image.open(p("mask.png")))
    alpha = np.asarray(PROD.getchannel("A"))
    assert m.shape == (H, W) and (m[alpha < 250] > 0).all() and (m == 0).mean() > .15
    Image.open(p("cutout.png")).resize((500, 625)).save(p("cutout-small.png"))
    run("mask", p("cutout-small.png"), p("mask-up.png"), "--like", p("photo.png"))
    assert Image.open(p("mask-up.png")).size == (W, H)
    Image.new("RGB", (900, 900)).save(p("square.png"))
    assert "isn't of that photo" in run("mask", p("cutout.png"), p("x.png"), "--like", p("square.png"), ok=False)
    assert ".png" in run("mask", p("cutout.png"), p("x.jpg"), ok=False)


@case
def a_see_through_cutout_warns():
    glass = product(see_through=True)
    cutout_of(photo_of(glass, STUDIO), glass).save(p("glass.png"))
    assert "see-through" in run("mask", p("glass.png"), p("glass-mask.png"))


def flux_result(mask_path, before=None, redraw=False):
    """What a masked edit returns: a new scene where the mask is white, the first picture where it is black."""
    before = before or PHOTO
    return Image.composite(scene(7), before.filter(ImageFilter.GaussianBlur(1.5)) if redraw else before, Image.open(mask_path))


@case
def kept_passes_a_true_lock_and_stops_a_redrawn_product():
    flux_result(p("mask.png")).save(p("flux.png"))
    assert "no tile changed" in run("kept", p("photo.png"), p("flux.png"), p("mask.png"))
    flux_result(p("mask.png"), redraw=True).save(p("flux-redrawn.png"))
    assert "not kept" in run("kept", p("photo.png"), p("flux-redrawn.png"), p("mask.png"), ok=False)
    Image.open(p("flux.png")).resize((800, 1000)).save(p("flux-small.png"))
    assert "sizes differ" in run("kept", p("photo.png"), p("flux-small.png"), p("mask.png"), ok=False)


@case
def kept_stops_one_changed_letter_and_a_wiped_line_of_small_print():
    # Small print is far under 1% of the product, so a share of all locked pixels can't see it change.
    printed = photo_of(product(text="printed"), STUDIO)
    printed.save(p("printed.png"))
    printed.save(p("printed.jpg"), quality=90)
    locked = np.asarray(Image.open(p("mask.png"))) == 0
    for ref in ("printed.png", "printed.jpg"):
        before = Image.open(p(ref)).convert("RGB")
        flux_result(p("mask.png"), before).save(p("flux-true.png"))
        assert "no tile changed" in run("kept", p(ref), p("flux-true.png"), p("mask.png")), ref
        for what, drawn in (("changed", product(text="changed")), ("wiped", product())):
            redrawn = np.asarray(before).copy()  # the reference's own pixels, but for the small print
            differs = (np.asarray(photo_of(drawn, STUDIO)) != np.asarray(printed)).any(axis=2)
            redrawn[differs] = np.asarray(photo_of(drawn, STUDIO))[differs]
            after = flux_result(p("mask.png"), Image.fromarray(redrawn))
            share = (np.abs(np.asarray(before).astype(int) - np.asarray(after).astype(int)).max(axis=2)[locked] > 8).mean()
            assert 0 < share < .005, "under the old limit of 0.5% of the locked pixels"
            after.save(p(f"flux-{what}.png"))
            out = run("kept", p(ref), p(f"flux-{what}.png"), p("mask.png"), ok=False)
            assert "not kept" in out and "tiles" in out, (ref, what)


@case
def kept_allows_nothing_from_a_png_and_a_few_levels_from_a_jpeg():
    one = flux_result(p("mask.png"), Image.open(p("printed.png")).convert("RGB"))
    px = one.getpixel((500, 700))
    one.putpixel((500, 700), (px[0], px[1], px[2] ^ 1))  # one locked pixel, one level
    one.save(p("flux-one-pixel.png"))
    assert "not kept" in run("kept", p("printed.png"), p("flux-one-pixel.png"), p("mask.png"), ok=False)
    # Another program reading the same JPEG: brightness a few levels off, colours up to 12 (measured: Pillow against macOS).
    rng = np.random.default_rng(2)
    read = np.asarray(Image.open(p("printed.jpg")).convert("YCbCr")).astype(int)
    read[..., 0] += rng.integers(-3, 4, read.shape[:2])
    read[..., 1:] += rng.integers(-12, 13, read[..., 1:].shape)
    other = Image.fromarray(np.clip(read, 0, 255).astype("uint8"), "YCbCr").convert("RGB")
    assert np.abs(np.asarray(other).astype(int) - np.asarray(Image.open(p("printed.jpg")).convert("RGB"))).max() > 16
    flux_result(p("mask.png"), other).save(p("flux-other-reader.png"))
    assert "brightness only" in run("kept", p("printed.jpg"), p("flux-other-reader.png"), p("mask.png"))


def edit(shift=(0, 0), scale=1.0, relit=1.0, prod=None, size=None):
    """A model's edit of the photo: a new scene, the product redrawn (softer, relit), perhaps moved or resized."""
    pr = (prod or product(shift=shift, scale=scale)).filter(ImageFilter.GaussianBlur(.8))
    rgb = Image.fromarray(np.clip(np.asarray(pr.convert("RGB")) * relit, 0, 255).astype("uint8")).convert("RGBA")
    rgb.putalpha(pr.getchannel("A"))
    out = photo_of(rgb, scene(3))
    return out.resize(size, Image.LANCZOS) if size else out


@case
def restore_puts_the_real_pixels_back():
    edit(relit=.8).save(p("edit.png"))
    out = run("restore", p("cutout.png"), p("edit.png"), p("restored.png"))
    assert "moved 0, 0 px" in out and "AI label: compositeSynthetic" in out
    r, alpha = np.asarray(Image.open(p("restored.png")).convert("RGB")).astype(int), np.asarray(PROD.getchannel("A"))
    inside = np.asarray(Image.fromarray(alpha).filter(ImageFilter.MinFilter(9))) == 255
    assert np.abs(r - np.asarray(PHOTO).astype(int)).max(axis=2)[inside].max() == 0, "the photo's own pixels"
    assert np.abs(r - np.asarray(Image.open(p("edit.png"))).astype(int)).max(axis=2)[alpha == 0].max() == 0, "the edit's own scene"


@case
def restore_follows_a_small_move_and_takes_the_smaller_size():
    edit(shift=(10, -6)).save(p("edit-moved.png"))
    out = run("restore", p("cutout.png"), p("edit-moved.png"), p("restored-moved.png"))
    dx, dy = (int(v) for v in re.search(r"moved (-?\d+), (-?\d+) px", out).groups())
    assert abs(dx - 10) <= 3 and abs(dy + 6) <= 3, out  # found at a small size, so to within a few pixels
    r = np.asarray(Image.open(p("restored-moved.png")).convert("RGB")).astype(int)
    assert np.abs(r[700 + dy, 500 + dx] - np.asarray(PHOTO).astype(int)[700, 500]).max() == 0, "pasted where the edit drew it"
    edit(size=(800, 1000)).save(p("edit-small.png"))
    run("restore", p("cutout.png"), p("edit-small.png"), p("restored-small.jpg"))
    assert Image.open(p("restored-small.jpg")).size == (800, 1000)


@case
def restore_stops_when_the_product_was_resized_moved_far_removed_or_recropped():
    for name, picture in (("bigger", edit(scale=1.08)), ("a-little-bigger", edit(scale=1.03)), ("smaller", edit(scale=.94)), ("far", edit(shift=(70, 0))),
                          ("gone", scene(3)), ("other", edit(prod=product(scale=.6, shift=(-180, -300))))):
        picture.save(p(f"edit-{name}.png"))
        run("restore", p("cutout.png"), p(f"edit-{name}.png"), p("x.png"), ok=False)
    edit().crop((0, 0, 1000, 1000)).save(p("edit-square.png"))
    assert "changed the crop" in run("restore", p("cutout.png"), p("edit-square.png"), p("x.png"), ok=False)


@case
def restore_stops_when_one_part_was_drawn_another_shape():
    # The whole outline matched while the cap was drawn 1.7 times too wide, and the wide cap stayed in the file.
    for name, cap in (("wide-cap", .6), ("wider-cap", .42), ("a-little-wider-cap", .385)):
        edit(prod=product(cap=cap)).save(p(f"edit-{name}.png"))
        out = run("restore", p("cutout.png"), p(f"edit-{name}.png"), p(f"x-{name}.png"), ok=False)
        assert "a stretch of the product's outline" in out and not os.path.exists(p(f"x-{name}.png")), name
    # Half a percent larger is a pixel or two at the outline: it passes, and the agent is told to look.
    edit(scale=1.005).save(p("edit-half-percent.png"))
    assert "look along the outline" in run("restore", p("cutout.png"), p("edit-half-percent.png"), p("restored-half-percent.png"))
    edit(scale=1.02).save(p("edit-two-percent.png"))
    run("restore", p("cutout.png"), p("edit-two-percent.png"), p("x.png"), ok=False)
    # Where the background has the product's own tone the outline can't be seen, so nothing can be checked there.
    dark = scene(3)
    ImageDraw.Draw(dark).rectangle((300, 150, 700, 420), fill=(22, 22, 24))
    photo_of(PROD, dark).save(p("edit-dark-behind-cap.png"))
    assert "own tone" in run("restore", p("cutout.png"), p("edit-dark-behind-cap.png"), p("x.png"), ok=False)


@case
def restore_works_on_a_product_with_no_detail():
    plain = product(plain=True)
    cutout_of(photo_of(plain, STUDIO), plain).save(p("plain-cutout.png"))
    edit(prod=plain).save(p("plain-edit.png"))
    run("restore", p("plain-cutout.png"), p("plain-edit.png"), p("plain-restored.png"))
    edit(prod=product(plain=True, scale=1.08)).save(p("plain-edit-bigger.png"))
    run("restore", p("plain-cutout.png"), p("plain-edit-bigger.png"), p("x.png"), ok=False)
    # On a ground close to the product's own tone the outline is faint, and still found.
    photo_of(PROD, Image.new("RGB", (W, H), (170, 110, 45))).save(p("edit-low-contrast.png"))
    run("restore", p("cutout.png"), p("edit-low-contrast.png"), p("x.png"))


@case
def trim_keeps_transparency_and_crops_to_the_product():
    run("trim", p("cutout.png"), p("trimmed.png"))
    t = Image.open(p("trimmed.png"))
    assert t.mode == "RGBA" and t.getchannel("A").getextrema() == (0, 255)
    assert 600 < t.width < 680 and 780 < t.height < 860, t.size
    assert ".png" in run("trim", p("cutout.png"), p("x.jpg"), ok=False)


@case
def a_generated_cutout_keeps_its_label_through_trim_and_place():
    # A model-drawn object on transparent came out of trim and place with no label and no warning.
    run("resize", p("cutout.png"), p("drawn-cutout.png"), f"{W}x{H}", "--label", "generated")
    assert "AI label: trainedAlgorithmicMedia" in run("trim", p("drawn-cutout.png"), p("drawn-trimmed.png"))
    assert "AI label: trainedAlgorithmicMedia" in run("facts", p("drawn-trimmed.png"))
    assert "AI label: trainedAlgorithmicMedia" in run("place", p("drawn-cutout.png"), "800x1000", p("drawn-white.png"))
    assert "AI label: compositeSynthetic" in run("place", p("drawn-cutout.png"), p("scene.png"), p("drawn-scene.png"), "--fit", .5)
    assert "AI label: none" in run("place", p("drawn-cutout.png"), "800x1000", p("drawn-none.png"), "--label", "none")
    out = run("trim", p("cutout.png"), p("real-trimmed.png"))
    assert "NOTE no AI label in the cut-out" in out and "AI label: none" in out


@case
def resize_gives_exact_pixels_and_carries_the_label():
    out = run("resize", p("placed.jpg"), p("pmax.jpg"), "1200x628", "--focus", .6, .5)
    assert "AI label: compositeSynthetic" in out and Image.open(p("pmax.jpg")).size == (1200, 628)
    assert "WARN no AI label" in run("resize", p("photo.png"), p("small.png"), "500x625")
    assert "AI label: trainedAlgorithmicMedia" in run("resize", p("scene.png"), p("gen.png"), "500x625", "--label", "generated")
    assert "AI label: trainedAlgorithmicMedia" in run("resize", p("gen.png"), p("gen2.jpg"), "400x500")
    assert "WARN enlarged" in run("resize", p("gen.png"), p("big.png"), "1500x1875")
    run("resize", p("cutout.png"), p("cut-small.png"), "400x500")
    assert Image.open(p("cut-small.png")).mode == "RGBA"
    assert "save as .png or .jpg" in run("resize", p("scene.png"), p("x.webp"), "500x625", ok=False)
    assert "isn't a size" in run("resize", p("scene.png"), p("x.png"), "1200", ok=False)
    assert "transparent" in run("resize", p("cutout.png"), p("x.jpg"), "400x500", ok=False)


@case
def side_puts_two_details_at_one_height():
    run("side", p("photo.png"), p("restored.png"), p("side.png"), "--a", .2, .4, .8, .8, "--b", .2, .4, .8, .8)
    s = Image.open(p("side.png"))
    assert s.height == 900 and s.width == 2 * round(600 * 900 / 500) + 20


def turned_photo(path):
    """PHOTO as a phone stores a portrait shot: lying on its side, with a tag (orientation 6) that says to turn it."""
    exif = Image.Exif()
    exif[0x0112] = 6
    PHOTO.transpose(Image.ROTATE_90).save(path, quality=95, exif=exif)


@case
def a_photo_stored_sideways_gets_an_upright_copy_first():
    # The server reads the stored size (1250x1000 here), keep.py read it upright (1000x1250), so no mask fitted.
    turned_photo(p("sideways.jpg"))
    with Image.open(p("sideways.jpg")) as raw:
        assert raw.size == (H, W)
    assert "stored turned" in run("facts", p("sideways.jpg"))
    out = run("mask", p("cutout.png"), p("x-mask.png"), "--like", p("sideways.jpg"), ok=False)
    assert "keep.py upright" in out and not os.path.exists(p("x-mask.png"))
    assert "in place of" in run("upright", p("sideways.jpg"), p("upright.jpg"))
    with Image.open(p("upright.jpg")) as copy:
        assert copy.size == (W, H) and copy.getexif().get(0x0112, 1) == 1, "upright as stored, with no tag left"
        assert np.abs(np.asarray(copy.convert("RGB")).astype(int) - np.asarray(PHOTO).astype(int)).mean() < 2, "the same picture, the right way up"
    run("mask", p("cutout.png"), p("upright-mask.png"), "--like", p("upright.jpg"))
    assert Image.open(p("upright-mask.png")).size == (W, H)
    out = run("upright", p("photo.png"), p("x-copy.png"))
    assert "Nothing written" in out and not os.path.exists(p("x-copy.png"))


def profile(name, red, green, blue):
    """A small colour profile for a display with these primaries (as XYZ under D50) and a gamma of 2.2."""
    def tag(kind, body):
        return kind + bytes(4) + body
    def xyz(v):
        return tag(b"XYZ ", b"".join(int(round(c * 65536)).to_bytes(4, "big", signed=True) for c in v))
    curve = tag(b"curv", (1).to_bytes(4, "big") + int(2.2 * 256).to_bytes(2, "big") + bytes(2))
    text = name.encode() + b"\0"
    tags = [(b"desc", tag(b"desc", len(text).to_bytes(4, "big") + text + bytes(4 + 4 + 2 + 1 + 67))), (b"cprt", tag(b"text", b"none\0")),
            (b"wtpt", xyz((.9642, 1, .8249))), (b"rXYZ", xyz(red)), (b"gXYZ", xyz(green)), (b"bXYZ", xyz(blue)), (b"rTRC", curve), (b"gTRC", curve), (b"bTRC", curve)]
    table, data, at = b"", b"", 128 + 4 + 12 * len(tags)
    for sig, body in tags:
        table += sig + at.to_bytes(4, "big") + len(body).to_bytes(4, "big")
        body += bytes(-len(body) % 4)
        data, at = data + body, at + len(body)
    head = bytes(4) + bytes(4) + bytes.fromhex("02100000") + b"mntrRGB XYZ " + bytes(12) + b"acsp" + bytes(4 + 4 + 4 + 4 + 8 + 4)
    head += b"".join(int(round(c * 65536)).to_bytes(4, "big") for c in (.9642, 1, .8249)) + bytes(4 + 16 + 28)
    whole = head + len(tags).to_bytes(4, "big") + table + data
    return len(whole).to_bytes(4, "big") + whole[4:]


@case
def colours_in_another_profile_become_srgb_numbers():
    # A wide-gamut cut-out was saved with the same numbers and no profile, so its red went dull.
    p3 = profile("Wide test display", (.5151, .2412, -.0011), (.2919, .6922, .0419), (.1571, .0666, .7841))
    assert ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(__import__("io").BytesIO(p3))).strip() == "Wide test display"
    red = Image.new("RGBA", (400, 500), (0, 0, 0, 0))
    ImageDraw.Draw(red).rectangle((100, 100, 300, 420), fill=(230, 60, 40, 255))
    red.save(p("p3-cutout.png"), icc_profile=p3)
    out = run("place", p("p3-cutout.png"), "600x800", p("p3-white.png"))
    assert "colours converted from Wide test display to sRGB" in out
    with Image.open(p("p3-white.png")) as placed:
        r, g, b = placed.convert("RGB").getpixel((300, 500))
        assert r > 240 and g < 50 and b < 35 and "icc_profile" not in placed.info, (r, g, b)
    # A picture already in sRGB keeps its numbers exactly.
    red.save(p("srgb-cutout.png"), icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    assert "converted" not in run("place", p("srgb-cutout.png"), "600x800", p("srgb-white.png"))
    assert Image.open(p("srgb-white.png")).convert("RGB").getpixel((300, 500)) == (230, 60, 40)
    # kept compares the files' own numbers: the lock is on those.
    wide = PHOTO.copy()
    wide.save(p("p3-photo.png"), icc_profile=p3)
    flux_result(p("mask.png")).save(p("p3-flux.png"))
    out = run("kept", p("p3-photo.png"), p("p3-flux.png"), p("mask.png"))
    assert "no tile changed" in out and "converted" not in out
    assert "sRGB copy" in run("mask", p("cutout.png"), p("p3-mask.png"), "--like", p("p3-photo.png"))
    assert "in place of" in run("upright", p("p3-photo.png"), p("p3-upright.png"))


print(f"{len(passed)} passed on Python {sys.version.split()[0]}, Pillow {PIL.__version__}, numpy {np.__version__}")
