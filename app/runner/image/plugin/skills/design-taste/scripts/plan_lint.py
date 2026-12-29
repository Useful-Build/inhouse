"""Lint a design plan before anything is drawn. Standard library only.

    python3 plan_lint.py plan.json          # exit 1 on any ERROR
    python3 plan_lint.py --example          # a filled-in plan to copy

The plan is a small JSON file (its fields are in the example). It catches a plan that is the one you'd write for any
similar request: the plan names your reflex and the lint compares. A palette and the reason for it are always needed:
accent is the least, support, ink, ground and series are yours to add. Add fonts and sizes (with medium) when you choose
them yourself and it checks those too; leave them out when a kit or a template sets them.
"""
from __future__ import annotations

import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from markup import contrast, hsv, parse_color  # noqa: E402

EXAMPLE = {
    "subject": "Fern Street Pottery, evening and weekend classes; how full each class ran in June",
    "reader": "the owner, deciding the autumn timetable",
    "notice": "Three morning classes don't cover the rent",
    "reflex": {"accent": "#0F766E", "type": "serif headline over sans body", "layout": "four equal number cards, then a chart grid"},
    "palette": {"accent": "#2F6B4F", "support": "#D9B45B"},
    "palette_from": "chosen",
    "palette_reason": "no brand colour given: copper-green glaze and straw belong to a pottery studio, and the green stays readable in small bars",
    "layout": "one large number, then the timetable with each class shaded by how full it ran",
    "signature": "the week drawn as a timetable, not as bars"
}
FROM = ("brand", "product", "chosen")
COLOURS = ("accent", "support", "ink", "ground", "series")        # what the kits take, by the same names
FONTS = {  # what is there when the file opens on someone else's machine
    "pptx": {"calibri", "cambria", "arial", "georgia", "times new roman", "verdana", "tahoma", "trebuchet ms", "courier new", "consolas"},
    "pdf": {"helvetica", "times", "courier", "carlito", "caladea", "liberation sans", "liberation serif", "liberation mono", "dejavu sans"},
    "html": {"system-ui", "-apple-system", "segoe ui", "roboto", "helvetica neue", "arial", "helvetica", "georgia", "cambria", "charter",
             "iowan old style", "sitka text", "bitstream charter", "optima", "candara", "gill sans",  "times new roman", "sans-serif", "serif", "monospace", "ui-monospace", "menlo", "consolas", "courier new"}}
FONTS["docx"] = FONTS["xlsx"] = FONTS["pptx"]
SMALLEST = {"html": 12, "pptx": 10, "pdf": 8, "docx": 8, "xlsx": 9}
EMPTY_WORDS = {"clean", "modern", "premium", "sleek", "minimal", "minimalist", "professional", "elegant", "sophisticated", "bold", "fresh", "trustworthy",
               "trust", "calm", "calming", "corporate", "neutral", "stylish", "contemporary", "polished", "refined", "nice", "pleasant", "serious", "looks", "look",
               "feel", "feels", "good", "great", "simple", "and", "a", "an", "the", "it", "is", "for", "with", "to", "of", "that", "very", "more", "business", "colour", "color"}
# Accents a model reaches for when nobody chose one: (name, from hue, to hue)
REACH = [("teal", 158, 190), ("indigo or violet", 234, 290)]


def hue_gap(a, b):
    return abs((a - b + 180) % 360 - 180)


def lint(p: dict) -> tuple[list, list]:
    err, warn = [], []
    for k in ("subject", "reader", "notice", "reflex", "palette", "palette_from", "palette_reason", "layout", "signature"):
        if not p.get(k):
            err.append(f"{k} is missing" + (": choose the colours for this job, there is no default to fall back on" if k == "palette" else ""))
    if err:
        return err, warn
    medium = p.get("medium", "html")
    if medium not in FONTS:
        err.append(f"medium is one of {', '.join(sorted(FONTS))}")
        return err, warn
    if p["palette_from"] not in FROM:
        err.append("palette_from is brand (given by the person, a brand fact, a team skill, a file or the brand's own pages), "
                   "product (what they sell or make), or chosen (yours, for this subject, reader and medium)")
    pal = p["palette"]
    if not isinstance(pal, dict) or not pal.get("accent") or set(pal) - set(COLOURS):
        err.append(f'palette is {{"accent": "#RRGGBB"}} and, if you want them, {", ".join(COLOURS[1:])}')
        return err, warn
    sets = pal.get("series") or []
    col = {}
    for k, v in [*((k, pal[k]) for k in COLOURS[:-1] if pal.get(k)), *((f"series {i}", v) for i, v in enumerate(sets, 1))]:
        col[k] = parse_color(v)
        if col[k] is None:
            err.append(f"{k}: {v!r} is not a colour")
            return err, warn
    ground = col.get("ground", (1.0, 1.0, 1.0))
    text = col.get("ink") or max(((0, 0, 0), (1, 1, 1)), key=lambda c: contrast(c, ground))
    if contrast(text, ground) < 7:
        err.append(f"{'ink' if 'ink' in col else 'the best text colour'} on ground is {contrast(text, ground):.1f}:1, needs 7:1")
    if len(sets) == 1 or len(sets) > 5:
        err.append(f"series has {len(sets)} colours: 2 to 5, and only when a chart has categories of equal weight")

    # the palette needs a reason
    brand = p["palette_from"] == "brand"
    words = [w for w in re.findall(r"[a-z]+", str(p["palette_reason"]).lower()) if w not in EMPTY_WORDS]
    if len(words) < (1 if brand else 3):
        err.append("palette_reason says nothing about this job (\"clean and modern\" fits anyone). In one line: what in the subject, the "
                   "reader or the medium do these colours come from or serve?")
    h, s, v = hsv(col["accent"])
    if not brand:
        if s < 0.12 and all(hsv(c)[1] < 0.12 for c in col.values()):
            warn.append("black, white and grey only: that's the look of a file nobody chose colours for. Keep it only if the reason is about this subject")
        for name, x, y in REACH:
            if x <= h <= y and s > 0.35 and v > 0.4:
                warn.append(f"the accent is {name}, the colour a model picks when nobody chose one. Keep it only if the subject really is that colour")
        reflex = parse_color(str((p["reflex"] if isinstance(p["reflex"], dict) else {}).get("accent", "")))
        if reflex and hsv(reflex)[1] > 0.15 and s > 0.15 and hue_gap(h, hsv(reflex)[0]) < 25:
            (err if p["palette_from"] == "chosen" else warn).append("the accent is your own reflex colour: you named it as the one you'd use for anyone. Choose again for this job")
        if str(pal["accent"]).upper() == EXAMPLE["palette"]["accent"]:
            err.append("the accent is the example's. It was chosen for a pottery school: choose yours")

    # the ground
    gh, gs, gv = hsv(ground)
    fonts = [p["fonts"]] if isinstance(p.get("fonts"), str) else list(p.get("fonts") or [])
    if not brand and gv > 0.85 and 20 <= gh <= 65 and gs > 0.025:
        serif = "serif" in re.sub(r"sans-serif", "", str(fonts).lower()) or any(f.lower() in ("georgia", "cambria", "caladea", "charter", "iowan old style") for f in fonts)
        clay = 5 <= h <= 30 and s > 0.35
        if serif or clay:
            (err if serif and clay else warn).append("a cream ground with a " + " and a ".join(["serif"] * serif + ["clay or terracotta accent"] * clay) +
                                                     ": cream, serif and clay together are the best-known generated look. Change one unless the brand owns them")
    if gv < 0.2 and medium in ("pdf", "docx", "xlsx") and not brand:
        warn.append("a near-black ground on something people print: go light unless the person asked for dark")

    # reflexes in words
    reflex = p["reflex"] if isinstance(p["reflex"], dict) else {}
    if not {"accent", "type", "layout"} <= set(reflex):
        err.append("reflex names the accent, type and layout you'd produce for any request like this one")
    else:
        a, b = (set(re.findall(r"[a-z]{4,}", str(x).lower())) for x in (reflex["layout"], p["layout"]))
        if a and len(a & b) / len(a) > 0.6:
            warn.append("the layout is your reflex layout in the same words: what about this content asks for another shape?")
    if re.search(r"\band\b|,|\+", p["signature"]) and len(p["signature"].split()) > 14:
        warn.append("signature lists several things. Pick the one a reader would remember and keep the rest plain")

    # type
    names = [f.split(",")[0].strip().lower().strip("'\"") for f in fonts]     # a font stack counts as its first font
    if len(names) > 2:
        err.append(f"{len(names)} fonts: one or two, each with a job")
    for f in names:
        if f not in FONTS[medium]:
            err.append(f"{f} isn't on the reader's machine and can't be loaded in a {medium} file: use {', '.join(sorted(FONTS[medium])[:6])}")
    sizes = sorted({float(x) for x in p.get("sizes") or []})
    if len(sizes) > 6:
        err.append(f"{len(sizes)} sizes: six at most, four or five is better")
    for a, b in zip(sizes, sizes[1:]):
        if b / a < 1.2:
            (err if b / a < 1.12 else warn).append(f"sizes {a:g} and {b:g} are too close to tell apart: at least 1.2 times, 1.25 or more is clearer")
    if sizes and sizes[0] < SMALLEST[medium]:
        err.append(f"{sizes[0]:g} is under the smallest readable size for {medium} ({SMALLEST[medium]})")
    if len(sizes) > 1 and sizes[-1] / sizes[0] < 2:
        warn.append("the largest size is under twice the smallest: the page will have no clear entry point")
    return err, warn


def main():
    if "--example" in sys.argv:
        print(json.dumps(EXAMPLE, indent=1, ensure_ascii=False))
        return
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        err, warn = lint(json.load(f))
    for e in err:
        print("ERROR", e)
    for w in warn:
        print("WARN ", w)
    print(f"plan: {len(err)} errors, {len(warn)} warnings" + ("" if err or warn else ". Build it as written"))
    sys.exit(1 if err else 0)


if __name__ == "__main__":
    main()
