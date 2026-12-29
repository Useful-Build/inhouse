"""The one check to run before you hand a file over.

    python3 check.py outputs/page.html --expect expected.json
    python3 check.py outputs/deck.pptx --must "cost by studio" --must "plan for spring"
    python3 check.py outputs/report.pdf --pages 4-5
    any of them: --brand "#RRGGBB,#RRGGBB"  --keep cream,identical-cards

It runs the checker for the file's type (is it safe, correct and readable?), then design-taste's slop_check (does it
look generated?). Exit 1 when either fails. Fix, run again, two rounds at most.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SLOP = HERE.parents[1] / "design-taste" / "scripts" / "slop_check.py"
BY_TYPE = {".html": ("check_page.py", ["expect"]), ".htm": ("check_page.py", ["expect"]),
           ".pptx": ("check_deck.py", ["must"]), ".pdf": ("check_pdf.py", ["pages", "margin"])}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--expect", help="html: a JSON file of numbers you worked out a second way")
    ap.add_argument("--must", action="append", help="pptx: something the person asked for (repeat)")
    ap.add_argument("--pages", help="pdf: the page count you planned, 4 or 3-5")
    ap.add_argument("--margin", help="pdf: the least side margin in points, 24 unless you say")
    ap.add_argument("--brand", help="the brand's own colours, comma separated, so they aren't counted as a default")
    ap.add_argument("--keep", help="tells you keep on purpose, comma separated")
    a = ap.parse_args()
    kind = Path(a.file).suffix.lower()
    if not Path(a.file).is_file():
        sys.exit(f"ERROR no such file: {a.file}")
    if not SLOP.is_file():
        sys.exit(f"ERROR the design-taste skill isn't beside this one ({SLOP})")
    script, takes = BY_TYPE.get(kind, (None, []))
    jobs = []
    if script:
        args = [f"--{k}={v}" for k in takes for v in ([getattr(a, k)] if isinstance(getattr(a, k), str) else getattr(a, k) or [])]
        jobs.append((script, [str(HERE / script), a.file, *args]))
    unused = [k for k in ("expect", "must", "pages", "margin") if getattr(a, k) and k not in takes]
    if unused:
        sys.exit(f"ERROR --{unused[0]} doesn't apply to a {kind} file")
    jobs.append(("does it look generated?", [str(SLOP), a.file, *([f"--brand={a.brand}"] if a.brand else []), *([f"--keep={a.keep}"] if a.keep else [])]))
    failed = False
    for name, cmd in jobs:
        print(f"== {name}", flush=True)
        failed |= subprocess.run([sys.executable, *cmd], check=False).returncode != 0
    print("== NOT READY: fix the lines above" if failed else "== passed" + (": now look at it (preview.py)" if kind in (".html", ".htm", ".pptx") else ": now open it with Read"))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
