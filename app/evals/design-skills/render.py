"""Render one run's output to PNGs for the judge.

    python3 render.py <run-dir> <render-dir> <kind>

kind is pdf (pdftoppm), pptx (LibreOffice to PDF, then pdftoppm) or html (headless Chrome, light then dark, at a
laptop's width). pdf needs only Poppler; pptx and html start an office app or a browser, so on the Mac they run through
the heavy lock (the orchestrator's): `~/.agents/tools/heavy-lock.sh python3 render.py ...`.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

run, out, kind = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
files = sorted((run / "outputs").glob({"pdf": "*.pdf", "pptx": "*.pptx", "html": "*.htm*"}[kind]))
if len(files) != 1:
    sys.exit(f"{run}: expected one {kind} output, found {[f.name for f in files]}")
src = files[0]
out.mkdir(parents=True, exist_ok=False)

if kind == "pdf":
    subprocess.run(["pdftoppm", "-png", "-r", "80", str(src), str(out / "page")], check=True)
elif kind == "pptx":
    soffice = shutil.which("soffice") or "/Applications/LibreOffice.app/Contents/MacOS/soffice"
    tmp = out / ".pdf"
    if Path(soffice).exists():
        subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(tmp), str(src)], check=True, timeout=300)
    else:  # no LibreOffice on this Mac: Keynote exports it (the first run asks once to let the terminal control Keynote)
        tmp.mkdir()
        script = ('on run argv\ntell application "Keynote"\nset d to open (POSIX file (item 1 of argv))\n'
                  'export d to (POSIX file (item 2 of argv)) as PDF\nclose d saving no\nend tell\nend run')
        subprocess.run(["osascript", "-e", script, str(src), str(tmp / "deck.pdf")], check=True, timeout=300)
    subprocess.run(["pdftoppm", "-png", "-r", "60", str(next(tmp.glob("*.pdf"))), str(out / "slide")], check=True)
    shutil.rmtree(tmp)
else:
    chrome = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    for name, extra in (("1-light", []), ("2-dark", ["--force-dark-mode", "--blink-settings=preferredColorScheme=0"])):
        subprocess.run([chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--window-size=1440,2200",
                        f"--screenshot={out / (name + '.png')}", *extra, src.as_uri()], check=True, timeout=120,
                       capture_output=True)
print(f"{out}: {sorted(p.name for p in out.glob('*.png'))}")
