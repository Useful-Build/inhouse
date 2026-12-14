#!/bin/sh
# Renders the dashboards (headless Chrome) and decks (LibreOffice or Keynote), then judges each pair in both orders.
# Starts a browser and an office app, so on the Mac it runs through the heavy lock:
#   ~/.agents/tools/heavy-lock.sh sh app/evals/design-skills/finish.sh <work-root>
# <work-root> holds runs/ from run.py; renders/ and judge/ are written beside it.
set -eu
W=$1
cd "$(dirname "$0")"
for t in dash-sales dash-marketing; do for a in before after; do python3 render.py "$W/runs/$t-$a" "$W/renders/$t-$a" html; done; done
for t in deck-review deck-pitch; do for a in before after; do python3 render.py "$W/runs/$t-$a" "$W/renders/$t-$a" pptx; done; done
for t in dash-sales dash-marketing deck-review deck-pitch; do for o in ab ba; do python3 judge.py "$t" "$W/renders" "$W/judge" "$o"; done; done
