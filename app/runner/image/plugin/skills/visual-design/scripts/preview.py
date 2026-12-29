"""Turn a finished file into an image you can look at with the Read tool.

    python3 preview.py outputs/page.html        # the page as laid out from its own CSS
    python3 preview.py outputs/deck.pptx        # every slide on one contact sheet
    python3 preview.py outputs/deck.pptx --office   # also converts with LibreOffice when this machine has it

It works without a browser: pages and decks are drawn here with stand-in fonts. Judge layout, weight, emptiness and
order from it, not exact pixels. A PDF needs no preview: Read opens it.

A page is only drawn when the drawing can be trusted: pagekit's pages, and hand-written ones made of plain HTML and
CSS. One that draws with a script, sits on background pictures or is laid out with tables (an email) would come out
wrong here, and a wrong picture sends you fixing things that aren't broken. For those it says so and draws nothing.
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
OFFICE = ("/opt/libreoffice26.8/program/soffice", "soffice", "libreoffice")
TMP = os.environ.get("TMPDIR") or tempfile.gettempdir()


def office(path: str) -> str | None:
    """The deck as a PDF, or None with the reason printed. The sandbox may not let it run; that's not an error."""
    exe = next((e for e in map(shutil.which, OFFICE) if e), None)
    if not exe:
        print("NOTE  no LibreOffice here: the sketch is the preview")
        return None
    with tempfile.TemporaryDirectory(dir=TMP) as home:
        try:
            r = subprocess.run([exe, f"-env:UserInstallation=file://{home}", "--headless", "--convert-to", "pdf", "--outdir", TMP, path],
                               capture_output=True, text=True, timeout=100)
        except (OSError, subprocess.TimeoutExpired) as e:
            print(f"NOTE  LibreOffice didn't run ({type(e).__name__}): the sketch is the preview")
            return None
    out = os.path.join(TMP, os.path.splitext(os.path.basename(path))[0] + ".pdf")
    if r.returncode or not os.path.exists(out):
        print(f"NOTE  LibreOffice gave no PDF ({r.stderr.strip()[-120:]}): the sketch is the preview")
        return None
    return out


def cant_draw(raw: str) -> str:
    """Why this page would come out wrong without a browser; "" when it can be drawn."""
    if re.search(r"<body[^>]*\bdata-look=", raw):
        return ""
    if re.search(r"<canvas\b", raw, re.I) or re.search(r"<script\b(?![^>]*application/(?:ld\+)?json)", raw, re.I):
        return "it draws or changes itself with a script"
    if re.search(r"<table\b(?:(?!</table>).)*<table\b", raw, re.I | re.S):
        return "it's laid out with tables inside tables, as emails are"
    if re.search(r"background(?:-image)?\s*:[^;}]*url\(", raw, re.I):
        return "it has text over background pictures"
    return ""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--office", action="store_true")
    a = ap.parse_args()
    base, ext = os.path.splitext(os.path.basename(a.file))
    out = os.path.join(TMP, f"{base}-preview.png")
    if ext.lower() in (".html", ".htm", ".svg"):
        with open(a.file, encoding="utf-8") as f:
            raw = f.read()
        why = cant_draw(raw)
        if why:
            print(f"NOTE  no picture of this page: {why}, and without a browser it would be drawn wrong. That's not a fault in the page. "
                  "check.py has read its markup; go through your own HTML once more for the five questions")
            return
        from sketch_page import Page
        im = Page(raw).draw()
    elif ext.lower() == ".pptx":
        from pptx import Presentation
        if not len(Presentation(a.file).slides):
            raise SystemExit("ERROR the deck has no slides")
        from sketch_deck import sheet
        im = sheet(a.file)
    else:
        raise SystemExit("preview.py draws .html, .svg and .pptx. Open a PDF or an image with Read")
    im.thumbnail((1600, 4000))
    im.save(out)
    print(f"look at {out} ({im.width} x {im.height}) with Read")
    if a.office and ext.lower() == ".pptx":
        pdf = office(a.file)
        if pdf:
            print(f"and {pdf} (LibreOffice's own rendering)")


if __name__ == "__main__":
    main()
